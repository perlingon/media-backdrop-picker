// node --test test/*.test.js        The thumbs against a pretend Jellyfin and media-image-matcher
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, beforeEach, test } = require('node:test');
const { createThumbs } = require('../thumbs');

const quiet = { log() {}, error() {} }, text = b64 => Buffer.from(b64, 'base64').toString();
let matcher, url, drawn, rules, items, done, mirror, writes, dir, thumbs, tags;
before(async () => {
  matcher = http.createServer((req, res) => {
    let d = ''; req.on('data', c => d += c); req.on('end', () => {
      const reply = (code, o) => { res.writeHead(code); res.end(JSON.stringify(o)); };
      if (req.method === 'GET') return reply(200, { thumb: rules });
      const b = JSON.parse(d), what = `${text(b.backdrop.image)}+${text(b.logo.image)}${b.mirror ? ' mirrored' : ''} v${rules}`;
      drawn.push(what);
      if (what.includes('broken')) return reply(500, { error: 'nope' });
      reply(200, { image: Buffer.from(what).toString('base64') });
    });
  });
  await new Promise(r => matcher.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${matcher.address().port}`;
});
after(() => matcher.close());

const put = (id, type, data) => { const i = items[id]; i.files[type] = data; if (type === 'Backdrop') i.backdropTags = ['t' + ++tags]; else i.imageTags[type] = 't' + ++tags; };
const title = (id, thumb) => { items[id] = { id, name: id, kind: 'movie', imageTags: {}, backdropTags: [], files: {} }; put(id, 'Backdrop', 'sea'); put(id, 'Logo', 'JAWS'); if (thumb) put(id, 'Thumb', thumb); };
const media = {
  getItem: async id => items[id] ? structuredClone(items[id]) : null,
  listItems: async () => structuredClone(Object.values(items)),
  fetchImage: async (id, type, n) => new Response(items[id].files[n ? type + n : type], { headers: { 'content-type': 'image/png' } }),
  setImage: async (id, type, data, mime) => { writes.push([id, mime]); put(id, type, data.toString()); },
  deleteImage: async (id, type) => { writes.push([id, 'delete']); delete items[id].files[type]; delete items[id].imageTags[type]; },
};
const make = () => createThumbs({ media, matcher: url, dir, finished: id => done.has(id), mirrored: async () => mirror.length ? mirror.shift() : false, log: quiet, pause: 1, patience: 200 });
const thumbOf = id => items[id].files.Thumb, copies = () => fs.readdirSync(path.join(dir, 'thumbs', 'backup')).length;
beforeEach(() => {
  drawn = []; writes = []; rules = 1; items = {}; tags = 0; mirror = [];
  title('empty'); title('has', 'theirs'); title('waits');
  done = new Set(['empty', 'has']);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thumbs-'));
  thumbs = make();
});

test('nothing is written until it is turned on', async () => {
  assert.equal(thumbs.active(), false);
  await thumbs.run(); thumbs.changed('empty'); await new Promise(r => setTimeout(r, 20));
  assert.deepEqual([writes, drawn], [[], []]);
});

test('missing: only finished titles with a logo and without a thumb', async () => {
  title('nologo'); delete items.nologo.imageTags.Logo; done.add('nologo');
  thumbs.change({ mode: 'missing' }); await thumbs.run();
  assert.deepEqual(writes, [['empty', 'image/jpeg']]);
  assert.equal(thumbOf('empty'), 'sea+JAWS v1');
  assert.equal(thumbs.job().made, 1);
  await thumbs.run();
  assert.equal(writes.length, 1);
});

test('prefer: takes the place of others, and the other modes bring them back', async () => {
  thumbs.change({ mode: 'prefer' }); await thumbs.run();
  assert.equal(thumbOf('has'), 'sea+JAWS v1');
  assert.equal(copies(), 1);
  thumbs = make();                                    // remembered after a restart
  thumbs.change({ mode: 'missing' }); await thumbs.run();
  assert.equal(thumbOf('has'), 'theirs');
  assert.equal(thumbOf('empty'), 'sea+JAWS v1');
  assert.deepEqual(writes.at(-1), ['has', 'image/png']);
  assert.equal(copies(), 0);
  thumbs.change({ mode: 'off' }); await thumbs.run();
  assert.equal(thumbOf('empty'), undefined);
  assert.equal(thumbOf('has'), 'theirs');
  assert.equal(thumbs.active(), false);
});

test('made again when the backdrop, the logo, the mirroring or the rules change, but not for new tags alone', async () => {
  thumbs.change({ mode: 'missing' }); await thumbs.run();
  put('empty', 'Backdrop', 'sea'); put('empty', 'Thumb', thumbOf('empty')); await thumbs.run();
  assert.equal(drawn.length, 1);
  put('empty', 'Backdrop', 'beach'); await thumbs.run();
  assert.equal(thumbOf('empty'), 'beach+JAWS v1');
  put('empty', 'Logo', 'HAJEN'); await thumbs.run();
  assert.equal(thumbOf('empty'), 'beach+HAJEN v1');
  mirror = [null, null, true]; await thumbs.run();
  assert.equal(thumbOf('empty'), 'beach+HAJEN mirrored v1');
  rules = 2; await thumbs.run();
  assert.equal(thumbOf('empty'), 'beach+HAJEN v2');
});

test('undo brings the old one back, also the copy of a later one', async () => {
  thumbs.change({ mode: 'prefer' }); await thumbs.run();
  put('has', 'Thumb', 'newer'); await thumbs.run();
  assert.equal(thumbOf('has'), 'sea+JAWS v1');
  assert.equal(copies(), 1);
  assert.equal(await thumbs.undo('has'), true);
  assert.equal(thumbOf('has'), 'newer');
  assert.equal(await thumbs.undo('has'), false);
});

test('a thumb somebody puts there afterwards is left alone when only missing ones are filled', async () => {
  thumbs.change({ mode: 'missing' }); await thumbs.run();
  put('empty', 'Thumb', 'mine'); await thumbs.run();
  assert.equal(thumbOf('empty'), 'mine');
  thumbs.change({ mode: 'off' }); await thumbs.run();
  assert.equal(thumbOf('empty'), 'mine');
});

test('ours stays while the title waits for a new decision, but not without its logo', async () => {
  thumbs.change({ mode: 'missing' }); await thumbs.run();
  done.clear(); await thumbs.run();
  assert.equal(thumbOf('empty'), 'sea+JAWS v1');
  delete items.empty.imageTags.Logo; await thumbs.run();
  assert.equal(thumbOf('empty'), undefined);
});

test('a failure changes nothing', async () => {
  put('has', 'Logo', 'broken');
  thumbs.change({ mode: 'prefer' }); await thumbs.run();
  assert.equal(thumbs.job().failed, 1);
  assert.equal(thumbOf('has'), 'theirs');
  assert.equal(thumbOf('empty'), 'sea+JAWS v1');
  put('has', 'Logo', 'JAWS');
  const real = media.setImage; media.setImage = async () => { throw new Error('full'); };
  try { await thumbs.run(); } finally { media.setImage = real; }
  assert.equal(copies(), 0);
  assert.equal(await thumbs.undo('has'), false);
});

test('who owns the thumb, for the mirroring of the backdrop', async () => {
  assert.equal(thumbs.owns(items.has), false);
  thumbs.change({ mode: 'prefer' });
  assert.equal(thumbs.owns(items.has), true);         // about to be ours
  title('waits', 'theirs');
  assert.equal(thumbs.owns(items.waits), false);
  thumbs.change({ mode: 'missing' }); await thumbs.run();
  assert.equal(thumbs.owns(items.has), false);
  assert.equal(thumbs.owns(items.empty), true);
  put('empty', 'Thumb', thumbOf('empty'));            // only a new tag
  assert.equal(thumbs.owns(items.empty), false);
  await thumbs.settle(items.empty);
  assert.equal(thumbs.owns(items.empty), true);
});

test('what is picked for a title goes before the mode, until it is undone', async () => {
  thumbs.choose('has', 'made'); thumbs.choose('empty', 'kept');
  assert.equal(thumbs.active(), true);
  await thumbs.run();                                  // though they are turned off
  assert.equal(thumbOf('has'), 'sea+JAWS v1');
  assert.deepEqual(thumbs.options(items.has), { kept: true, ours: true, gets: 'made', other: false });
  assert.equal((await thumbs.kept(items.has)).data.toString(), 'theirs');
  thumbs = make();                                     // remembered after a restart
  thumbs.change({ mode: 'prefer' }); await thumbs.run();
  assert.equal(thumbOf('empty'), undefined);
  thumbs.choose('has', 'kept'); await thumbs.run();
  assert.equal(thumbOf('has'), 'theirs');
  await thumbs.undo('empty');
  assert.deepEqual(thumbs.options(items.empty), { kept: false, ours: false, gets: 'made', other: false });
  thumbs.change({ mode: 'missing' });
  assert.equal(thumbs.options(items.waits).gets, 'made');
  thumbs.choose('gone', 'made'); await thumbs.run();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'thumbs', 'choices.json'))).gone, undefined);
});

test('one that was found', async t => {
  const pictures = http.createServer((req, res) => { res.writeHead(req.url === '/gone' ? 404 : 200, { 'content-type': 'image/jpeg' }); res.end('found' + req.url); });
  await new Promise(r => pictures.listen(0, '127.0.0.1', r)); t.after(() => pictures.close());
  const at = `http://127.0.0.1:${pictures.address().port}`;
  thumbs.choose('has', { url: at + '/1' });
  assert.equal(thumbs.active(), true);
  await thumbs.run();
  assert.equal(thumbOf('has'), 'found/1');
  assert.equal(thumbs.owns(items.has), false);         // it isn't mirrored
  assert.deepEqual(thumbs.options(items.has), { kept: true, ours: true, url: at + '/1', gets: 'found', other: false });
  await thumbs.run(); assert.equal(writes.length, 1);
  thumbs.choose('has', { url: at + '/2' }); await thumbs.run();
  assert.equal(thumbOf('has'), 'found/2');
  thumbs.choose('has', { url: at + '/gone' }); await thumbs.run();
  assert.equal(thumbOf('has'), 'found/2');
  thumbs.choose('has', 'made'); await thumbs.run();
  assert.equal(thumbOf('has'), 'sea+JAWS v1');
  assert.equal(copies(), 1);
  await thumbs.undo('has');
  assert.deepEqual([thumbOf('has'), copies()], ['theirs', 0]);
});

test('another backdrop than the chosen one, where there is one', async () => {
  items.empty.backdropTags.push('second'); items.empty.files.Backdrop1 = 'forest';
  thumbs.change({ mode: 'prefer', backdrop: 'other' }); await thumbs.run();
  assert.equal(thumbOf('empty'), 'forest+JAWS v1');
  assert.equal(thumbOf('has'), 'sea+JAWS v1');
  thumbs.change({ backdrop: 'chosen' }); await thumbs.run();
  assert.equal(thumbOf('empty'), 'sea+JAWS v1');
});

test('the one-tone logo is used when there is one', async () => {
  let version = 'a';
  thumbs = createThumbs({ media, matcher: url, dir, finished: id => done.has(id), logoOf: async i => i.id === 'empty' ? { version, data: Buffer.from('mono ' + version) } : null, log: quiet });
  thumbs.change({ mode: 'prefer' }); await thumbs.run();
  assert.equal(thumbOf('empty'), 'sea+mono a v1');
  assert.equal(thumbOf('has'), 'sea+JAWS v1');
  version = 'b'; await thumbs.run();
  assert.equal(thumbOf('empty'), 'sea+mono b v1');
});
