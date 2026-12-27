// node --test test/*.test.js        The one-tone logos against a pretend Jellyfin and media-image-matcher
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createBakes } = require('../bakes');

test('made from the first logo that will do, and again only when that or the rules change', async () => {
  let asked = [], rules = 1, list = { a: [{ url: 'shadow' }, { url: 'good' }], b: [{ tag: 't1' }], c: [] };
  const matcher = http.createServer((req, res) => {
    let d = ''; req.on('data', c => d += c); req.on('end', () => {
      if (req.method === 'GET') return res.end(JSON.stringify({ logo: rules }));
      const b = JSON.parse(d), what = b.url || Buffer.from(b.image, 'base64').toString();
      asked.push(what);
      const png = s => Buffer.from(`${what} ${s}`).toString('base64');
      res.end(JSON.stringify(what === 'shadow' ? { unsupported: 'shadow' } : { dark: png('white'), light: png('black'), width: 9, height: 3 }));
    });
  });
  await new Promise(r => matcher.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bakes-'));
  const make = () => createBakes({ media: { fetchImage: async () => new Response('jellyfin') }, matcher: `http://127.0.0.1:${matcher.address().port}`, dir, sources: id => list[id], log: { error() {} } });
  try {
    let bakes = make();
    await bakes.run(['a', 'b', 'c']);
    assert.deepEqual(asked, ['shadow', 'good', 'jellyfin']);
    const text = (id, kind) => fs.readFileSync(bakes.file(id, kind).file, 'utf8');
    assert.deepEqual([text('a', 'dark'), text('a', 'light'), text('b', 'dark')], ['good white', 'good black', 'jellyfin white']);
    assert.equal(bakes.file('c', 'dark'), null);
    assert.equal(bakes.file('a', 'main'), null);

    bakes = make();                                       // remembered after a restart
    await bakes.run(['a', 'b', 'c']);
    assert.equal(asked.length, 3);
    const old = bakes.file('a', 'dark').version;
    list.a = [{ url: 'better' }];
    assert.notEqual((await bakes.make('a')).version, old);
    list.b = [];                                          // no logo any more
    assert.equal((await bakes.make('b')).none, 'no logo');
    assert.equal(bakes.file('b', 'dark'), null);
    await bakes.run(['b']);                               // a is gone from the library
    assert.deepEqual(fs.readdirSync(path.join(dir, 'logos', 'baked')), ['index.json']);
  } finally { matcher.close(); }
});
