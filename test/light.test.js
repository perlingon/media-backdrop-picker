const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { createLight } = require('../light');

async function matcher(t, { old = false, frameless = false } = {}) {
  const values = { white: 0.88, dim: 0.35, black: 0.1, broken: null, framed: 0.5, darkframe: 0.3 }, frames = { framed: 0.95, darkframe: 0.04 }, asked = [];
  const srv = http.createServer((req, res) => {
    let d = ''; req.on('data', c => d += c); req.on('end', () => {
      const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.method === 'GET') return json(200, { ok: true, ...(!old && { light: 1 }) });
      if (old) return json(404, { error: 'not found' });
      const { urls } = JSON.parse(d); asked.push(urls);
      json(200, { light: Object.fromEntries(urls.map(u => [u, values[u]])), ...(!frameless && { frame: Object.fromEntries(urls.map(u => [u, frames[u] ?? null])) }) });
    });
  });
  await new Promise(ok => srv.listen(0, ok)); t.after(() => srv.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'light-')); t.after(() => fs.rmSync(dir, { recursive: true }));
  return { asked, make: () => createLight({ matcher: `http://127.0.0.1:${srv.address().port}`, dir, log: { error() {} } }) };
}
const order = async (l, urls) => { const v = await l.of(urls); return [...urls].sort((a, b) => l.last(v[a]) - l.last(v[b])); };

test('without a preference only pictures with a light frame are moved', async t => {
  const l = (await matcher(t)).make();
  assert.deepEqual(await order(l, ['white', 'dim', 'black']), ['white', 'dim', 'black']);
  assert.deepEqual(await order(l, ['framed', 'darkframe', 'white']), ['darkframe', 'white', 'framed']);
  await l.change({ light: 'dark' });
  assert.deepEqual(await order(l, ['framed', 'white', 'dim']), ['dim', 'white', 'framed']);
});
test('a media-image-matcher that does not know about frames still measures the lightness', async t => {
  const l = (await matcher(t, { frameless: true })).make();
  await l.change({ light: 'dark' });
  assert.deepEqual(await order(l, ['framed', 'white', 'dim']), ['framed', 'dim', 'white']);
});
test('bright pictures go last for who wants dark ones, very dark ones for who wants bright', async t => {
  const m = await matcher(t), l = m.make(), all = ['white', 'broken', 'black', 'dim'];
  assert.deepEqual(await l.change({ light: 'dark' }), { light: 'dark', ready: true });
  assert.deepEqual(await order(l, all), ['broken', 'black', 'dim', 'white']);
  await l.change({ light: 'bright' });
  assert.deepEqual(await order(l, all), ['white', 'broken', 'dim', 'black']);
  assert.deepEqual(m.asked, [all, ['broken']]);                       // measured once, the one that failed is tried again
  assert.deepEqual(m.make().settings(), { light: 'bright' });         // kept
  assert.equal((await l.change({ light: 'purple' })).light, 'bright');
});
test('an older media-image-matcher leaves the order alone, and says so', async t => {
  const l = (await matcher(t, { old: true })).make();
  assert.deepEqual(await l.change({ light: 'dark' }), { light: 'dark', ready: false });
  assert.deepEqual(await order(l, ['white', 'dim']), ['white', 'dim']);
});
