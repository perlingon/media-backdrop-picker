// node --test test/*.test.js        The masks against a pretend Jellyfin and media-image-matcher
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, beforeEach, test } = require('node:test');
const { createMasks } = require('../masks');

const b64 = s => Buffer.from(s).toString('base64');
let matcher, url, asked, versions, answers, items, fetched, dir, masks;
const quiet = { log() {}, error() {} };

before(async () => {
  matcher = http.createServer((req, res) => {
    let d = ''; req.on('data', c => d += c); req.on('end', () => {
      const reply = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.method === 'GET') return reply(200, { ok: true, mask: versions });
      const body = JSON.parse(d), picture = Buffer.from(body.image, 'base64').toString();
      asked.push({ picture, allowMirror: body.allowMirror });
      if (answers[picture] === 'fail') return reply(500, { error: 'nope' });
      if (answers[picture] === 'tall') return reply(200, { ...versions, unsupported: 'not 16:9' });
      reply(200, { ...versions, decision: { mirror: body.allowMirror && picture.startsWith('left'), shift: .1, fill: 'reflection', fade_right: false, solid_left: false, solid_right: false },
        mask: b64('mask of ' + picture), images: { 1280: b64('small ' + picture), 1920: b64('large ' + picture) },
        background: { layers: [{ name: 'tiles', blend: [['overlay', 1]], image: b64('tiles') }], screen: { left: .24, top: 0, width: .69, height: .74 }, picture: { left: .54, top: 0, width: .41, height: .44 }, edges: {}, client: {} } });
    });
  });
  await new Promise(r => matcher.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${matcher.address().port}`;
});
after(() => matcher.close());

const media = {
  getItem: async id => items[id] ? { ...items[id], backdropTags: [...items[id].backdropTags] } : null,
  listItems: async f => Object.values(items).filter(i => f.seriesId ? i.seriesId === f.seriesId : f.kinds.includes(i.kind)),
  fetchImage: async (id, type, i) => { fetched++; return new Response(items[id].files[i]); },
};
const make = () => createMasks({ media, matcher: url, dir, log: quiet });
const idle = async m => { do await new Promise(r => setTimeout(r, 15)); while (m.status().running); };

beforeEach(() => {
  asked = []; answers = {}; fetched = 0; versions = { rules: 1, render: 1, recipe: 1 };
  items = {
    a1: { id: 'a1', kind: 'movie', imageTags: {}, backdropTags: ['t1', 't2'], files: ['left cat', 'dog'] },
    b1: { id: 'b1', kind: 'series', imageTags: {}, backdropTags: ['t3'], files: ['sea'] },
    b2: { id: 'b2', kind: 'season', seriesId: 'b1', imageTags: {}, backdropTags: ['t4'], files: ['sky'] },
  };
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'masks-'));
  masks = make();
});

test('a picture nobody has made is queued, and there the next time', async () => {
  assert.deepEqual(await masks.get('a1', 't1'), { status: 'queued' });
  await idle(masks);
  const r = await masks.get('a1', 't1');
  assert.equal(r.mirror, true);
  assert.deepEqual(r.widths, [1280, 1920]);
  assert.match(r.version, /^1\.1\.1-[0-9a-f]{8}$/);
  assert.deepEqual(masks.list(), { rules: 1, ready: ['t1', 't2'], mirrored: ['t1'] });
});

test('the sweep takes films, shows and seasons, once', async () => {
  assert.deepEqual(await masks.sweep(), { items: 3, queued: 3 });
  await idle(masks);
  assert.equal(asked.length, 4);
  assert.deepEqual(await masks.sweep(), { items: 3, queued: 0 });
  assert.equal(make().list().ready.length, 4);          // still there after a restart
});

test('the nearest width is sent, and a layer that is missing is not', async () => {
  masks.changed('a1'); await idle(masks);
  const read = (what, w) => { const f = masks.file('a1', 't1', what, w); return f && fs.readFileSync(f.file, 'utf8'); };
  assert.equal(read('image', 1000), 'small left cat');
  assert.equal(read('image', 1281), 'large left cat');
  assert.equal(read('image', 4000), 'large left cat');
  assert.equal(read('mask'), 'mask of left cat');
  assert.equal(read('tiles'), 'tiles');
  assert.equal(read('main'), null);
});

test('the same picture under a new tag is recognised, not worked out again', async () => {
  masks.changed('a1'); await idle(masks);
  items.a1.backdropTags = ['t9', 't2'];
  assert.deepEqual(await masks.get('a1', 't9'), { status: 'queued' });
  await idle(masks);
  assert.equal(asked.length, 2);
  assert.equal((await masks.get('a1', 't9')).mirror, true);
  assert.deepEqual(await masks.get('a1', 't1'), { status: 'stale' });
});

test('a title with its own thumb is not mirrored, also when the thumb came later', async () => {
  await masks.sweep(); await idle(masks);
  items.a1.imageTags = { Thumb: 'x' };
  assert.equal((await masks.sweep()).queued, 1);
  await idle(masks);
  const r = await masks.get('a1', 't1');
  assert.equal(r.mirror, false);
  assert.match(r.version, /n$/);
});

test('a thumb we make ourselves does not stop the mirroring', async () => {
  items.a1.imageTags = { Thumb: 'x' };
  await masks.sweep(); await idle(masks);
  assert.equal(await masks.mirrored(items.a1, 't1'), false);
  const settled = [];
  masks = createMasks({ media, matcher: url, dir, log: quiet, thumbs: { owns: i => i.id === 'a1', settle: async i => { settled.push(i.id); } } });
  assert.equal(await masks.mirrored(items.a1, 't1'), null);
  await idle(masks);
  assert.equal(await masks.mirrored(items.a1, 't1'), true);
  assert.ok(settled.includes('a1'));
});

test('new rules: the old answer is used until the new one is ready', async () => {
  await masks.sweep(); await idle(masks);
  versions = { rules: 2, render: 1, recipe: 1 };
  const later = make();
  assert.equal((await later.get('a1', 't1')).rules, 1);
  assert.equal((await later.sweep()).queued, 3);
  await idle(later);
  assert.equal((await later.get('a1', 't1')).rules, 2);
  assert.equal(later.list().rules, 2);
});

test('what is no longer in the library is cleared out', async () => {
  await masks.sweep(); await idle(masks);
  const folders = () => fs.readdirSync(path.join(dir, 'masks')).filter(f => f !== 'index.json').length;
  assert.equal(folders(), 4);
  delete items.a1;
  await masks.sweep();
  assert.equal(folders(), 2);
  assert.deepEqual(masks.list().ready, ['t3', 't4']);
});

test('nothing is cleared when a show could not be read', async () => {
  await masks.sweep(); await idle(masks);
  delete items.a1;
  const half = createMasks({ media: { ...media, listItems: async f => { if (f.seriesId) throw new Error('down'); return media.listItems(f); } }, matcher: url, dir, log: quiet });
  await half.sweep();
  assert.equal(half.list().ready.length, 4);
});

test('failures and pictures that cannot be used', async () => {
  answers = { 'left cat': 'fail', dog: 'tall' };
  masks.changed('a1'); await idle(masks);
  assert.deepEqual(await masks.get('a1', 't1'), { status: 'failed' });
  assert.deepEqual(await masks.get('a1', 't2'), { status: 'unsupported', reason: 'not 16:9' });
  assert.deepEqual(await masks.get('nope', 't1'), { status: 'unsupported', reason: 'kind' });
  assert.equal(asked.length, 2);
});

test('a picture that is swapped while it is fetched is left for the next round', async () => {
  const swapped = createMasks({ media: { ...media, fetchImage: async (...a) => { const r = await media.fetchImage(...a); items.a1.backdropTags = ['t1b', 't2']; return r; } }, matcher: url, dir, log: quiet });
  swapped.changed('a1'); await idle(swapped);
  assert.ok(!swapped.list().ready.includes('t1'));
});

test('a pass through the library can be followed to its end', async () => {
  answers = { sea: 'fail' };
  masks.sweep();
  assert.equal(masks.status().pass.running, true);
  await idle(masks);
  const { at, ...pass } = masks.status().pass;
  assert.deepEqual(pass, { running: false, total: 3, done: 3, failed: 1, stopped: false, error: null });
});

test('a pass with nothing to do ends at once, and one that could not start says why', async () => {
  await masks.sweep(); await idle(masks);
  await masks.sweep();
  assert.deepEqual([masks.status().pass.running, masks.status().pass.total], [false, 0]);
  const lost = createMasks({ media, matcher: 'http://127.0.0.1:1', dir, log: quiet });
  await lost.sweep();
  assert.equal(lost.status().pass.running, false);
  assert.ok(lost.status().pass.error);
});

test('a stopped pass leaves the rest, but not what somebody waits for', async () => {
  await masks.sweep();                          // a1 is being made, b1 and b2 wait
  masks.changed('b2');
  masks.stop();
  assert.deepEqual([masks.status().pass.running, masks.status().pass.stopped], [false, true]);
  await idle(masks);
  assert.deepEqual(masks.list().ready.sort(), ['t1', 't2', 't4']);
  assert.equal((await masks.sweep()).queued, 1);
});
