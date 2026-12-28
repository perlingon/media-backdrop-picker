// node --test test/*.test.js        The masks against a pretend Jellyfin and media-image-matcher
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, beforeEach, test } = require('node:test');
const { createMasks, layoutsIn, variantOf } = require('../masks');

const b64 = s => Buffer.from(s).toString('base64');
let matcher, url, asked, old, noLayouts, versions, answers, items, fetched, dir, masks;
const quiet = { log() {}, error() {} };

before(async () => {
  matcher = http.createServer((req, res) => {
    let d = ''; req.on('data', c => d += c); req.on('end', () => {
      const reply = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.method === 'GET') return reply(200, { ok: true, mask: versions });
      const body = JSON.parse(d), picture = Buffer.from(body.image, 'base64').toString();
      asked.push({ picture, allowMirror: body.allowMirror, ...(body.fade && { fade: body.fade, shift: body.shift }), ...(body.layout && { layout: body.layout }) });
      if (answers[body.fade] === 'fail') return reply(500, { error: 'nope' });
      if (answers[picture] === 'fail') return reply(500, { error: 'nope' });
      if (answers[picture] === 'tall') return reply(200, { ...versions, unsupported: 'not 16:9' });
      const how = old ? {} : { asked: { fade: (body.fade || 'left,bottom').split(',').filter(s => s !== 'none'), shift: body.shift || 'auto', placement: body.placement || 'right', ...(!noLayouts && { layout: body.layout || null }) } };
      const middle = body.placement === 'center' ? { mirror: false, shift: 0, fill: 'none', offset: -.1, solid: { left: '#102030' } } : {};
      const { baked, content, ...now } = versions, layout = body.layout || (body.placement === 'center' ? 'screensaver' : '');
      reply(200, { ...now, ...(baked && { baked: baked[layout] ?? baked[''] }), ...how, decision: { mirror: body.allowMirror && picture.startsWith('left'), shift: .1, fill: 'reflection', fade_right: false, solid_left: false, solid_right: false, ...middle },
        mask: b64('mask of ' + picture), images: { 1280: b64('small ' + picture + (body.fade ? ' ' + body.fade : '')), 1920: b64('large ' + picture) },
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
const make = more => createMasks({ media, matcher: url, dir, log: quiet, ...more });
const idle = async m => { do await new Promise(r => setTimeout(r, 15)); while (m.status().running); };

beforeEach(() => {
  asked = []; old = noLayouts = false; answers = {}; fetched = 0; versions = { rules: 1, render: 1, recipe: 1 };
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

test('an answer not yet made again with the current recipe says that it is outdated', async () => {
  await masks.sweep(); await idle(masks);
  assert.equal((await masks.get('a1', 't1')).outdated, undefined);
  versions = { rules: 1, render: 1, recipe: 2 };
  const later = make();
  answers['left cat'] = 'fail';                  // it can't be made again for now, so the old one stays
  await later.sweep(); await idle(later);
  assert.equal((await later.get('a1', 't1')).outdated, true);
  assert.equal((await later.get('a1', 't2')).outdated, undefined);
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
  await idle(masks);
});

test('what fade, shift and placement ask for', () => {
  const name = (fade, shift, placement) => variantOf({ fade, shift, placement }).name;
  assert.equal(name(), '');
  assert.equal(name('bottom,left', 'auto', 'right'), '');
  assert.equal(name('bottom,right,left'), 'lrb');
  assert.equal(name('none', 'none'), 'whole-still');
  assert.equal(name(null, 'none'), 'still');
  assert.equal(name(null, null, 'center'), 'mid');
  assert.equal(name('right,left', 'none', 'center'), 'mid-still');
  for (const [wrong, words] of [[{ fade: 'all' }, /not made yet/], [{ fade: 'left,right' }, /not made yet/], [{ fade: 'up' }, /must be/],
    [{ shift: 'up' }, /must be/], [{ placement: 'left' }, /not made yet/], [{ placement: 'center', fade: 'left,bottom' }, /not made yet/], [{ placement: 'up' }, /must be/]]) assert.match(variantOf(wrong).error, words);
});

test('a variant is made once somebody asks, and then for the whole library', async () => {
  await masks.sweep(); await idle(masks);
  assert.equal(asked.length, 4);
  const usual = await masks.get('a1', 't1');
  assert.deepEqual(await masks.get('a1', 't1', 'lrb'), { status: 'queued' });
  await idle(masks);
  assert.deepEqual(asked.slice(4).map(a => [a.picture, a.fade, a.shift]), [['left cat', 'left,right,bottom', 'auto'], ['dog', 'left,right,bottom', 'auto']]);
  const wide = await masks.get('a1', 't1', 'lrb');
  assert.deepEqual([wide.fade, wide.mirror], [['left', 'right', 'bottom'], usual.mirror]);
  assert.equal(wide.version, usual.version + '-lrb');
  assert.equal(fs.readFileSync(masks.file('a1', 't1', 'image', 1, 'lrb').file, 'utf8'), 'small left cat left,right,bottom');
  assert.equal(fs.readFileSync(masks.file('a1', 't1', 'image', 1).file, 'utf8'), 'small left cat');
  assert.deepEqual(masks.list().ready, ['t1', 't2', 't3', 't4']);
  const later = make();                          // remembered after a restart
  assert.equal((await later.sweep()).queued, 2);
  await idle(later);
  assert.equal((await later.sweep()).queued, 0);
  assert.equal(later.status().pictures, 4);
});

test('a picture in the middle comes with its place and its solid sides', async () => {
  await masks.get('a1', 't1'); await idle(masks);
  await masks.get('a1', 't1', 'mid'); await idle(masks);
  assert.ok(asked.some(a => a.picture === 'left cat' && a.fade === 'left,right' && a.shift === 'auto'));
  const r = await masks.get('a1', 't1', 'mid'), usual = await masks.get('a1', 't1');
  assert.deepEqual([r.placement, r.fade, r.mirror, r.offset, r.solid], ['center', ['left', 'right'], false, -.1, { left: '#102030' }]);
  assert.deepEqual([usual.mirror, 'offset' in usual], [true, false]);
  assert.deepEqual(masks.list().mirrored, ['t1']);          // the cards are turned as before
});

test('a title that may not be mirrored keeps that in its variants', async () => {
  items.a1.imageTags = { Thumb: 'x' };
  await masks.get('a1', 't1', 'whole-still'); await idle(masks);
  const r = await masks.get('a1', 't1', 'whole-still');
  assert.equal(r.mirror, false);
  assert.match(r.version, /n-whole-still$/);
  assert.deepEqual(asked.filter(a => a.fade).map(a => [a.allowMirror, a.fade, a.shift])[0], [false, 'none', 'none']);
});

test('a layout counts when its background is another than the shared one', () => {
  const layouts = layoutsIn({ client: { layouts: { comment: 'x', home: {}, library: {}, screensaver: {} } }, backgrounds: { comment: 'x', library: {}, screensaver: {} } });
  assert.deepEqual(layouts, { all: ['home', 'library', 'screensaver'], own: ['library', 'screensaver'] });
  const name = (layout, rest) => variantOf({ layout, ...rest }, layouts).name, center = { placement: 'center' };
  assert.deepEqual(['home', 'library', 'screensaver', 'gone'].map(l => name(l)), ['', 'atlibrary', 'atscreensaver', '']);
  assert.equal(name('library', { fade: 'left,right,bottom', shift: 'none' }), 'lrb-still-atlibrary');
  assert.deepEqual(['home', 'library', 'screensaver', 'gone'].map(l => name(l, center)), ['mid-athome', 'mid-atlibrary', 'mid', 'mid']);
  assert.equal(variantOf({ layout: 'library' }).name, '');                      // a recipe without own backgrounds
  assert.deepEqual(layoutsIn({}), { all: [], own: [] });
  for (const wrong of ['Home', '../x', 'a-b']) assert.match(variantOf({ layout: wrong }, layouts).error, /layout must be/);
});

test('the background of a layout is made and kept by itself', async () => {
  let known = null;
  masks = make({ layouts: () => known });
  await masks.get('a1', 't1'); await idle(masks);
  assert.deepEqual(await masks.get('a1', 't1', 'atlibrary'), { status: 'queued' });
  await idle(masks);
  assert.deepEqual(asked.filter(a => a.layout), [{ picture: 'left cat', allowMirror: true, fade: 'left,bottom', shift: 'auto', layout: 'library' }, { picture: 'dog', allowMirror: true, fade: 'left,bottom', shift: 'auto', layout: 'library' }]);
  const own = await masks.get('a1', 't1', 'atlibrary'), usual = await masks.get('a1', 't1');
  assert.equal(own.version, usual.version + '-atlibrary');
  assert.deepEqual(masks.layouts(), ['library']);
  known = { all: ['home'], own: [] };                   // taken out of the recipe: nothing more is made for it
  await masks.sweep(); await idle(masks);
  assert.equal(asked.filter(a => a.layout).length, 2);
  assert.deepEqual(masks.layouts(), []);
});

test('a matcher that does not know layouts does not get to answer for one', async () => {
  noLayouts = true;
  await masks.get('a1', 't1', 'atlibrary'); await idle(masks);
  assert.equal((await masks.get('a1', 't1', 'atlibrary')).status, 'failed');
  await masks.get('a1', 't1', 'lrb'); await idle(masks);
  assert.ok((await masks.get('a1', 't1', 'lrb')).version);
});

test('a variant that fails leaves the usual one alone', async () => {
  answers = { 'left,right,bottom': 'fail' };
  await masks.get('a1', 't1', 'lrb'); await idle(masks);
  assert.deepEqual(await masks.get('a1', 't1', 'lrb'), { status: 'failed' });
  assert.equal((await masks.get('a1', 't1')).mirror, true);
});

test('an older media-image-matcher does not pass the usual one off as a variant', async () => {
  old = true;
  await masks.get('a1', 't1', 'lrb'); await idle(masks);
  assert.deepEqual(await masks.get('a1', 't1', 'lrb'), { status: 'failed' });
  assert.equal((await masks.get('a1', 't1')).mirror, true);
});

test('a variant nobody asks for any more is cleared out', async () => {
  await masks.sweep();
  await masks.get('a1', 't1', 'lrb'); await idle(masks);
  const file = path.join(dir, 'masks', 'index.json'), index = JSON.parse(fs.readFileSync(file, 'utf8'));
  index.variants.lrb -= 61 * 864e5;
  fs.writeFileSync(file, JSON.stringify(index));
  const later = make();
  assert.equal((await later.sweep()).queued, 0);
  assert.equal(fs.readdirSync(path.join(dir, 'masks')).filter(f => f !== 'index.json').length, 4);
  assert.equal(later.list().ready.length, 4);
});

const saved = (shared, screensaver, content) => { versions = { rules: 1, render: 1, recipe: 1, baked: { '': shared, screensaver }, content }; };

test('a pushed recipe reaches the pictures it changes, and only those', async () => {
  await masks.sweep(); await masks.get('a1', 't1', 'mid'); await masks.sweep(); await idle(masks);
  assert.equal(asked.length, 8);
  const changes = [];
  saved('1', 'new', 'c1');                              // the shared one is what recipe 1 was
  masks = make({ client: () => ({ grain: 1 }), recipeChanged: async () => { changes.push('c'); } });
  await masks.follow();
  assert.equal(masks.status().follows.ready, null);
  await idle(masks); await masks.follow();
  assert.equal(asked.length, 12);
  assert.ok(asked.slice(8).every(a => a.fade === 'left,right'));
  assert.ok(masks.status().follows.ready);
  assert.equal(masks.status().follows.content, 'c1');
  assert.match((await masks.get('a1', 't1', 'mid')).version, /^1\.1\.new-/);
  assert.match((await masks.get('a1', 't1')).version, /^1\.1\.1-/);
  assert.deepEqual((await masks.get('a1', 't1')).background.client, { grain: 1 });
  saved('1', 'new', 'c2');                              // only what the clients draw
  await masks.follow(); await idle(masks);
  assert.equal(asked.length, 12);
  assert.equal(masks.status().follows.content, 'c2');
  assert.ok(masks.status().follows.ready);
  assert.equal(changes.length, 2);
});

test('after a restart in the middle the rest is made before it is called ready', async () => {
  saved('1', '1', 'c1'); await masks.follow(); await idle(masks); await masks.follow();
  saved('2', '1', 'c2');
  answers.dog = 'fail';
  await masks.follow(); await idle(masks);
  answers = {}; masks = make();
  await masks.follow();
  assert.equal(masks.status().follows.ready, null);
  await idle(masks); await masks.follow();
  assert.ok(masks.status().follows.ready);
  assert.match((await masks.get('a1', 't2')).version, /^1\.1\.2-/);
});

test('a new recipe leaves the mirroring known, and what somebody looks at goes first', async () => {
  saved('1', '1', 'c1'); await masks.sweep(); await idle(masks);
  saved('2', '1', 'c2'); masks = make();
  const n = asked.length;
  assert.equal(await masks.mirrored(items.a1, 't1'), true);
  assert.equal(asked.length, n);
  assert.match((await masks.get('b1', 't3')).version, /^1\.1\.1-/);      // the old one until then
  await idle(masks);
  assert.equal(asked.length, n + 1);
  assert.match((await masks.get('b1', 't3')).version, /^1\.1\.2-/);
});

test('an older media-image-matcher is not followed', async () => {
  await masks.follow();
  assert.equal(asked.length, 0);
  assert.equal(masks.status().follows.content, null);
});
