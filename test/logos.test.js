// node --test test/*.test.js        The choice of logo, and the search against a pretend Jellyfin and media-image-matcher
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { alike, bakeable, createLogos, DEFAULTS, rankLogos, sameLogo } = require('../logos');

const seen = (text, more = {}) => ({ empty: false, width: 900, height: 400, box: [50, 50, 800, 200], aspect: 4, opaque: false, grey: true, oneTone: true, level: 1,
  shadow: false, text, textScore: .95, script: text ? 'latin' : null, ...more });
const colour = { grey: false, oneTone: false, colours: 1, flat: false, level: .5 };
const size = (w, h) => ({ box: [0, 0, w, h], aspect: w / h });
const logo = (url, lang, s, more = {}) => ({ url, lang, votes: 0, seen: s, ...more });
const film = (englishName, originalName, originalLanguage, libraryLanguage = 'sv', name = englishName) => ({ name, englishName, originalName, originalLanguage, libraryLanguage });
const order = (title, list, s = {}) => rankLogos(title, list, { ...DEFAULTS, ...s }).filter(c => !c.j.reject).map(c => c.url);
const why = (title, c, s = {}) => rankLogos(title, [c], { ...DEFAULTS, ...s })[0].j.reject;

test('titles are compared without accents, spaces and signs', () => {
  assert.equal(alike('Lat den ratte komma in', 'Låt den rätte komma in'), 1);
  assert.equal(alike('STRANGERTHINGS', 'Stranger Things'), 1);
  assert.ok(alike('STRANGFR THNGS', 'Stranger Things') >= .6);
  assert.ok(alike('MAD MAX', 'Mad Max: Fury Road') >= .6);
  assert.ok(alike('CTankep', 'Stalker') < .6);
  assert.equal(alike('', 'Alien'), 0);
});

test('Swedish films get the Swedish logo, others the English one', () => {
  const swedish = film('Let the Right One In', 'Låt den rätte komma in', 'sv');
  assert.deepEqual(order(swedish, [logo('en', 'en', seen('LET THE RIGHT ONE IN')), logo('sv', 'sv', seen('LAT DEN RATTE KOMMA IN'))]), ['sv', 'en']);
  const french = film('Amélie', "Le Fabuleux Destin d'Amélie Poulain", 'fr');
  assert.deepEqual(order(french, [logo('fr', 'fr', seen('LE FABULEUX DESTIN')), logo('sv', 'sv', seen('AMELIE FRAN MONTMARTRE')), logo('en', 'en', seen('AMELIE'))]), ['en', 'sv', 'fr']);
  assert.deepEqual(order(film('The Godfather', 'The Godfather', 'en'), [logo('de', 'de', seen('DER PATE')), logo('same', 'de', seen('THE GODFATHER'))]), ['same']);
});

test('letters that cannot be read are left out, also when the language is missing or wrong', () => {
  const t = film('Spirited Away', '千と千尋の神隠し', 'ja');
  assert.equal(why(t, logo('a', 'ja', seen(''))), 'oläslig skrift');
  assert.equal(why(t, logo('b', null, seen('千の神', { script: 'han' }))), 'oläslig skrift');
  assert.equal(why(t, logo('c', 'en', seen('千の神', { script: 'han' }))), 'oläslig skrift');
  assert.equal(why(t, logo('d', 'ja', seen('SPIRITED AWAY'))), undefined);
  assert.equal(why(t, logo('f', 'zh', seen('千尋 SPIRITED AWAY'))), 'delvis oläslig skrift');
  assert.equal(why(t, logo('g', 'en', seen('SPIRITED 口 AWAY'))), undefined);
  // What the reader makes of Cyrillic letters is not the title
  const [bad] = rankLogos(film('Stalker', 'Сталкер', 'ru'), [logo('e', null, seen('CTankep'))], DEFAULTS);
  assert.equal(bad.j.unsure, true);
});

test('unread letters in the right language are as good as read ones, but not without a language', () => {
  const t = film('Dune', 'Dune', 'en');
  assert.deepEqual(order(t, [logo('read', 'en', seen('DUNE', colour)), logo('unread', 'en', seen(''))], { colour: 'mono' }), ['unread', 'read']);
  assert.deepEqual(order(t, [logo('nothing', null, seen('')), logo('read', null, seen('DUNE', colour))]), ['read', 'nothing']);
});

test('few colours before one tone and before many, or the other way round, and shadows last', () => {
  const t = film('Alien', 'Alien', 'en');
  const list = [logo('shadow', 'en', seen('ALIEN', { oneTone: false, shadow: true })), logo('colour', 'en', seen('ALIEN', colour), { votes: 9 }), logo('mono', 'en', seen('ALIEN')), logo('outline', 'en', seen('ALIEN', { oneTone: false }))];
  list.push(logo('many', 'en', seen('ALIEN', { ...colour, colours: 4 })));
  assert.deepEqual(order(t, list), ['colour', 'mono', 'outline', 'many', 'shadow']);
  assert.deepEqual(order(t, list, { colour: 'mono' }), ['mono', 'outline', 'colour', 'many', 'shadow']);
  assert.equal(order(t, list, { colour: 'none' })[0], 'colour');
  assert.equal(order(t, list, { colour: 'none' }).at(-1), 'shadow');
});

test('what the one-tone versions are made from', () => {
  const t = film('Let the Right One In', 'Låt den rätte komma in', 'sv');
  const sv = logo('sv', 'sv', seen('LAT DEN RATTE KOMMA IN', colour)), mono = logo('mono', 'sv', seen('LAT DEN RATTE KOMMA IN')), en = logo('en', 'en', seen('LET THE RIGHT ONE IN'));
  const shadow = logo('shadow', 'sv', seen('LAT DEN RATTE KOMMA IN', { shadow: true })), red = logo('red', 'sv', seen('LAT DEN RATTE KOMMA IN', { ...colour, flat: true }));
  const from = (main, ...list) => bakeable(t, list, main && { url: main.url, seen: main.seen }, DEFAULTS).map(c => c.url || c.tag);
  assert.deepEqual(from(mono, red, mono, en), ['mono']);           // the title's own when it will do
  assert.deepEqual(from(red, red, mono, en), ['red']);
  assert.deepEqual(from(sv, sv, shadow, red, mono, en), ['mono', 'red']);
  assert.deepEqual(from(sv, sv, en), []);                          // not in another language
  assert.deepEqual(from(null, en, sv), []);
  const enColour = logo('en', 'en', seen('LET THE RIGHT ONE IN', colour));
  assert.deepEqual(from(enColour, enColour, mono), ['mono']);      // but in a better one
  const unread = logo('unread', 'sv', seen('', colour)), da = logo('da', 'da', seen('LAT DEN RATTE KOMMA IN'));
  assert.deepEqual(from(unread, unread, da), ['da']);             // the right name, whatever language it is filed under
  const small = logo('small', 'sv', seen('LAT DEN RATTE KOMMA IN', { box: [0, 0, 300, 90] })), tiny = logo('tiny', 'sv', seen('LAT DEN RATTE KOMMA IN', { box: [0, 0, 200, 60] }));
  assert.deepEqual(from(sv, sv, tiny, small), ['small']);         // they may be smaller than the title's own
  assert.deepEqual(bakeable(t, [mono, en], { tag: 't', seen: seen('LAT DEN RATTE KOMMA IN', colour) }, DEFAULTS).map(c => c.url), ['mono']);
  assert.deepEqual(bakeable(t, [mono], { tag: 't', seen: seen('LAT DEN RATTE KOMMA IN') }, DEFAULTS).map(c => c.tag), ['t']);
});

test('shape and least size', () => {
  const t = film('Alien', 'Alien', 'en'), wide = logo('wide', 'en', seen('ALIEN', size(900, 200))), tall = logo('tall', 'en', seen('ALIEN', size(600, 500)), { votes: 5 });
  assert.equal(order(t, [tall, wide])[0], 'wide');
  assert.equal(order(t, [tall, wide], { shape: 'tall' })[0], 'tall');
  assert.equal(order(t, [tall, wide], { shape: 'none' })[0], 'tall');
  assert.equal(why(t, logo('a', 'en', seen('ALIEN', size(400, 100)))), 'för liten');
  assert.equal(why(t, logo('a', 'en', seen('ALIEN', size(300, 200)))), undefined);
  assert.equal(why(t, logo('a', 'en', null)), 'kunde inte läsas');
});

test('the same logo in another size is recognised', () => {
  assert.ok(sameLogo(seen('ALIEN'), seen('ALIEN', { width: 450 })));
  assert.ok(!sameLogo(seen('ALIEN'), seen('ALIEN', { level: 0 })));
  assert.ok(!sameLogo(null, seen('ALIEN')));
});

test('searches the library, keeps the answers and chooses again when the settings change', async t => {
  const answers = { 'http://x/mono': seen('ALIEN'), 'http://x/colour': seen('ALIEN', { ...colour, ...size(600, 500) }) };
  let rules = 1, asked = 0;
  const matcher = http.createServer((req, res) => {
    let d = ''; req.on('data', c => d += c); req.on('end', () => {
      if (req.method === 'GET') return res.end(JSON.stringify({ ok: true, logo: rules }));
      asked++;
      const body = JSON.parse(d);
      res.end(JSON.stringify({ logos: { ...Object.fromEntries((body.urls || []).map(u => [u, answers[u] || null])), ...(body.images && { current: answers['http://x/colour'] }) } }));
    });
  });
  await new Promise(r => matcher.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logos-'));
  t.after(() => { matcher.close(); fs.rmSync(dir, { recursive: true }); });
  const item = (id, tag) => ({ id, kind: 'movie', type: 'Movie', name: 'Alien ' + id, year: 1979, providerIds: { tmdb: id }, imageTags: tag ? { Logo: tag } : {} });
  let items = [item('a1', 'old'), item('b2', null), { ...item('c3', null), providerIds: {} }, item('d4', null)];
  const media = { listItems: async () => items, getItem: async id => items.find(i => i.id === id), fetchImage: async () => new Response('picture'), metadataLanguage: async () => 'sv' };
  const find = async it => {
    if (it.id === 'd4') throw new Error('TMDB 500');
    return { englishName: 'Alien', originalName: 'Alien', originalLanguage: 'en', candidates: [logo('http://x/colour', 'en'), logo('http://x/mono', 'en'), logo('http://x/gone', 'en'), logo('http://x/mono', 'en')] };
  };
  const make = () => createLogos({ media, matcher: `http://127.0.0.1:${matcher.address().port}`, dir, find, log: { log() {}, error() {} } });
  const logos = make(), states = l => l.list().items.map(i => [i.id, i.status, i.pick.url]);
  logos.change({ colour: 'mono' });
  await logos.run();
  assert.deepEqual([logos.list().job.done, logos.list().job.failed, logos.list().job.error], [3, 1, null]);
  assert.deepEqual(states(logos), [['a1', 'change', 'http://x/mono'], ['b2', 'new', 'http://x/mono']]);
  assert.deepEqual(logos.detail('a1').candidates.map(c => c.reject), [null, null, 'kunde inte läsas']);
  assert.equal(logos.detail('ff'), null);

  logos.change({ colour: 'none', shape: 'tall', minWidth: 'x' });
  assert.deepEqual(states(logos), [['a1', 'same', 'http://x/colour'], ['b2', 'new', 'http://x/colour']]);
  assert.deepEqual(states(make()), states(logos));                    // after a restart

  items = items.filter(i => i.id !== 'b2' && i.id !== 'd4');
  asked = 0; await logos.run();
  assert.equal(asked, 0);                                             // nothing new
  assert.deepEqual(states(logos).map(s => s[0]), ['a1']);
  rules = 2; await logos.run();
  assert.equal(asked, 2);
  rules = undefined; await logos.run();
  assert.match(logos.list().job.error, /behöver uppdateras/);
});

test('takes a logo, keeps a copy of the old one and puts it back', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logos-')), png = Buffer.from('cropped');
  const matcher = http.createServer((req, res) => {
    let d = ''; req.on('data', c => d += c); req.on('end', () => {
      if (req.method === 'GET') return res.end(JSON.stringify({ ok: true, logo: 1 }));
      const body = JSON.parse(d);
      if (req.url === '/logo/crop') return res.end(JSON.stringify({ image: png.toString('base64'), width: 800, height: 200 }));
      res.end(JSON.stringify({ logos: Object.fromEntries([...(body.urls || []), ...Object.keys(body.images || {})].map(k => [k, seen('ALIEN')])) }));
    });
  });
  await new Promise(r => matcher.listen(0, '127.0.0.1', r));
  t.after(() => { matcher.close(); fs.rmSync(dir, { recursive: true }); });
  const has = { a1: Buffer.from('old'), b2: null }, tags = { a1: 'old', b2: null }; let writes = 0, broken = false;
  const put = (id, data) => { writes++; has[id] = data; tags[id] = data ? 'tag' + writes : null; };
  const item = id => ({ id, kind: 'movie', type: 'Movie', name: 'Alien', year: 1979, providerIds: { tmdb: id }, imageTags: tags[id] ? { Logo: tags[id] } : {} });
  const media = { listItems: async () => Object.keys(has).map(item), getItem: async id => item(id), fetchImage: async id => new Response(has[id]), metadataLanguage: async () => 'sv',
    setImage: async (id, type, data) => { if (broken) throw new Error('Jellyfin 500'); put(id, data); }, deleteImage: async id => put(id, null) };
  const find = async () => ({ englishName: 'Alien', originalName: 'Alien', originalLanguage: 'en', candidates: [logo('http://x/one', 'en'), logo('http://x/two', 'en')] });
  const make = () => createLogos({ media, matcher: `http://127.0.0.1:${matcher.address().port}`, dir, find, log: { log() {}, error() {} } });
  let logos = make(); await logos.run();

  await assert.rejects(logos.take('a1', 'http://evil/x'), /finns inte/);
  broken = true; await assert.rejects(logos.take('a1', 'http://x/one'), /500/); broken = false;
  assert.equal(writes, 0); assert.deepEqual(logos.choices, {});

  await logos.take('a1', 'http://x/one'); assert.deepEqual(has.a1, png);
  await logos.take('a1', 'http://x/two');                             // changing one's mind keeps the first copy
  await logos.take('b2', 'http://x/one'); await logos.take('b2', 'current');
  logos = make();                                                      // after a restart
  assert.equal(logos.detail('a1').choice.url, 'http://x/two');
  assert.equal(logos.detail('a1').current.tag, tags.a1);

  assert.equal((await logos.check('a1')).status, 'ok');
  tags.a1 = 'moved'; const before = writes;                            // the same file with another tag
  assert.equal((await logos.check('a1')).status, 'ok'); assert.equal(writes, before);
  has.a1 = Buffer.from('from another source'); tags.a1 = 'other';
  assert.equal((await logos.check('a1')).status, 'restored'); assert.deepEqual(has.a1, png);

  await logos.undo('a1'); await logos.undo('b2');
  assert.equal(has.a1.toString(), 'old'); assert.equal(has.b2, null); assert.deepEqual(logos.choices, {});
  assert.equal((await logos.check('a1')).status, 'none');
  await logos.take('a1', null); assert.equal(has.a1, null);
  await logos.undo('a1'); assert.equal(has.a1.toString(), 'old');
});
