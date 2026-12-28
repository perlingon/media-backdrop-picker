// Which logo a title should have. Searching only makes suggestions; take() is what writes to the media server,
// after a copy of the logo that was there has been kept, and undo() puts that one back.
// media-image-matcher looks at the pictures (POST /logo); this file finds candidates, chooses and keeps the answers.
//
// DATA_DIR/logos/settings.json     what the user prefers, see DEFAULTS
// DATA_DIR/logos/<item id>.json    { at, looked, stamp, title..., current, candidates }: enough to choose again with
//                                  other settings without asking anybody
// DATA_DIR/logos/choices.json      what has been decided, by item id: { url, tag, at, before } where url is null for no
//                                  logo and 'current' for the one that was there; before = the copy, null if there was none
// DATA_DIR/logos/backup/           the copies
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULTS = { colour: 'few', shape: 'wide', minWidth: 500, minHeight: 150, ownLanguages: ['sv'] };
const SHAPES = ['wide', 'none', 'tall'];
const COLOURS = ['few', 'none', 'mono'];   // few = in colour, but not in many
const FEW = 2;
const WIDE = 2.5;                    // this many times wider than tall, or more, is wide
const MAX_CANDIDATES = 25;           // per title; those in likely languages first
const KEEP_DAYS = 30;                // an answer older than this is looked up again
const SURE = 0.75;                   // the reader's own certainty, below this its text proves nothing
const ALIKE = 0.6;
// Languages usually written with other letters than Latin ones, by TMDB's codes (cn = Cantonese)
const UNREADABLE = new Set(('ja zh cn ko th ru uk be bg mk sr kk ky mn tg el ar fa ur ps ug he yi hi mr ne sa bn as pa gu or ta te kn ml si km lo my ka hy am ti bo dz').split(' '));

// ---------- text ----------
const plain = s => (s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss')
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const pairs = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const p = s.slice(i, i + 2); m.set(p, (m.get(p) || 0) + 1); } return m; };
/** How alike two titles are, 0 to 1. Spaces don't count, and one may be a part of the other (a series' name before the film's) */
function alike(a, b) {
  const x = plain(a).replace(/ /g, ''), y = plain(b).replace(/ /g, '');
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  if (short.length >= 4 && long.includes(short)) return Math.max(.8, short.length / long.length);
  const p = pairs(x), q = pairs(y);
  let same = 0, all = 0;
  for (const [k, n] of p) same += Math.min(n, q.get(k) || 0);
  for (const m of [p, q]) for (const n of m.values()) all += n;
  return all ? 2 * same / all : 0;
}

const keyOf = url => crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);

// ---------- the choice ----------
/** What speaks for and against one candidate. reject = why it can't be used */
function judge(c, title, s) {
  const seen = c.seen, own = s.ownLanguages.includes(title.originalLanguage), wanted = own ? title.originalLanguage : 'en';
  if (!seen) return { reject: 'kunde inte läsas' };
  if (seen.empty) return { reject: 'tom bild' };
  const [, , w, h] = seen.box;
  const names = { wanted: own ? [title.originalName, title.name] : [title.englishName, title.name], original: [title.originalName] };
  const best = list => Math.max(0, ...list.map(n => alike(seen.text, n)));
  const latin = plain(seen.text).length > 1 && seen.script !== 'han';
  const says = latin ? best([...names.wanted, ...names.original]) : 0, matches = says >= ALIKE;
  if (!matches) {
    if (UNREADABLE.has(c.lang)) return { reject: 'oläslig skrift' };
    if (seen.script === 'han' && seen.textScore >= SURE) return { reject: 'oläslig skrift' };
  }
  // Both the title and, say, Chinese characters. One alone may be a letter that was misread
  if ((seen.text.match(/\p{Script=Han}/gu) || []).length > 1 && seen.textScore >= SURE) return { reject: 'delvis oläslig skrift' };
  if (w < s.minWidth && h < s.minHeight) return { reject: 'för liten' };
  // Language: the wanted one, English, the library's, the film's own (or another where the title is the same), unknown
  const order = [wanted, 'en', title.libraryLanguage, title.originalLanguage];
  let tier = c.lang ? order.indexOf(c.lang) : best(names.wanted) >= ALIKE ? 0 : matches ? 3 : 4;
  if (tier < 0) {
    if (best(names.wanted) < ALIKE) return { reject: 'annat språk' };
    tier = 3;
  }
  const wrong = !matches && latin && seen.textScore >= SURE;       // it says something else, clearly
  const text = matches ? 0 : wrong ? 2 : c.lang ? 0 : 1;           // unread letters in the right language are as good as read ones
  const tones = seen.oneTone ? 0 : seen.grey ? 1 : seen.flat ? 2 : 3;
  const look = { mono: tones, few: seen.grey ? 1 + tones : (seen.colours ?? 1) <= FEW ? 0 : 3, none: 0 }[s.colour];
  return { tier, text, named: latin && best(names.wanted) >= ALIKE, opaque: seen.opaque ? 1 : 0, unsure: !matches && (wrong || !c.lang),
    look: (seen.shadow ? 4 : 0) + look,
    shape: s.shape === 'none' ? 0 : (w / h >= WIDE) === (s.shape === 'wide') ? 0 : 1,
    quality: Math.min(w, 1000) / 1000 + Math.min(c.votes || 0, 10) / 10 };
}
/** All candidates, the best first, each with its judgement as `j` */
function rankLogos(title, candidates, settings) {
  return candidates.map(c => ({ ...c, j: judge(c, title, settings) })).sort((a, b) => {
    if (!!a.j.reject !== !!b.j.reject) return a.j.reject ? 1 : -1;
    if (a.j.reject) return 0;
    for (const k of ['opaque', 'tier', 'text', 'look', 'shape']) if (a.j[k] !== b.j[k]) return a.j[k] - b.j[k];
    return b.j.quality - a.j.quality;
  });
}
/** Whether two looked at files show the same logo, whatever their sizes */
function sameLogo(a, b) {
  if (!a || !b || a.empty || b.empty) return false;
  return Math.abs(a.aspect / b.aspect - 1) < .02 && a.grey === b.grey && a.oneTone === b.oneTone && a.shadow === b.shadow
    && Math.abs(a.level - b.level) < .03 && (a.text === b.text || alike(a.text, b.text) >= ALIKE);
}

/** Whether it can be made into one tone without losing anything: only greys or a single colour, and no soft shadow */
const canBake = seen => !!seen && !seen.empty && !seen.opaque && !seen.shadow && (seen.grey || !!seen.flat);
/** The logos the one-tone versions can be made from, the best first: the title's own (main: { url } or { tag }, and seen) if it will do,
 *  else those in the same language or with the same words, then in a language that is preferred to it. They are for small sizes, so half the
 *  size that is asked of a logo is enough */
function bakeable(title, candidates, main, settings) {
  if (canBake(main?.seen)) return [main];
  const small = { ...settings, colour: 'mono', minWidth: settings.minWidth / 2, minHeight: settings.minHeight / 2 };
  const ranked = rankLogos(title, candidates, small).filter(c => !c.j.reject);
  const own = ranked.find(c => c.url === main?.url) || rankLogos(title, main?.seen ? [{ url: 'own', lang: null, votes: 0, seen: main.seen }] : [], small).find(c => !c.j.reject);
  const tier = own?.j.tier ?? ranked[0]?.j.tier, good = ranked.filter(c => canBake(c.seen) && !c.j.unsure);
  const same = good.filter(c => c.j.tier === tier || (tier === 0 && c.j.tier === 3 && c.j.named) || (main?.seen?.text && alike(c.seen.text, main.seen.text) >= ALIKE));
  return [...same, ...good.filter(c => !same.includes(c) && c.j.tier < tier)].slice(0, 5).map(c => ({ url: c.url, seen: c.seen }));
}

function readSettings(body, old) {
  const s = { ...old }, int = v => Math.min(Math.max(Math.round(Number(v)) || 0, 0), 4000);
  if (COLOURS.includes(body.colour)) s.colour = body.colour;
  if (SHAPES.includes(body.shape)) s.shape = body.shape;
  if (body.minWidth != null) s.minWidth = int(body.minWidth);
  if (body.minHeight != null) s.minHeight = int(body.minHeight);
  return s;
}

/** find(item) -> { englishName, originalName, originalLanguage, candidates: [{ url, thumb, lang, provider, votes }] } */
function createLogos({ media, matcher, dir, find, log = console, changed = () => {} }) {
  const ROOT = path.join(dir, 'logos'), SETTINGS = path.join(ROOT, 'settings.json'), CHOICES = path.join(ROOT, 'choices.json'), BACKUP = path.join(ROOT, 'backup');
  fs.mkdirSync(BACKUP, { recursive: true });
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const write = (f, o) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o)); fs.renameSync(f + '.tmp', f); };
  let { mono: _, ...settings } = { ...DEFAULTS, ...read(SETTINGS) };    // mono: what colour was called before
  const choices = read(CHOICES) || {};
  const saveChoices = () => write(CHOICES, choices);
  const fileOf = id => path.join(ROOT, id + '.json');

  // ---------- media-image-matcher ----------
  async function ask(body) {
    const r = await fetch(matcher + '/logo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(300000) });
    if (r.status === 404 || r.status === 501) throw new Error('media-image-matcher saknar /logo och behöver uppdateras');
    if (!r.ok) throw new Error('media-image-matcher svarade ' + r.status);
    return (await r.json()).logos;
  }
  /** The logo at url without its empty border, as PNG. The latest ones are kept: the page shows the file that is then saved */
  const crops = new Map();
  function crop(url) {
    if (!crops.has(url)) {
      const job = (async () => {
        const r = await fetch(matcher + '/logo/crop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal: AbortSignal.timeout(60000) });
        if (r.status === 404 || r.status === 501) throw new Error('media-image-matcher saknar /logo/crop och behöver uppdateras');
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error('media-image-matcher: ' + (j.error || r.status));
        return Buffer.from(j.image, 'base64');
      })();
      crops.set(url, job);
      job.catch(() => crops.delete(url));
      if (crops.size > 40) crops.delete(crops.keys().next().value);
    }
    return crops.get(url);
  }
  async function rulesNow() {
    const r = await fetch(matcher + '/', { signal: AbortSignal.timeout(5000) });
    const v = (await r.json()).logo;
    if (!v) throw new Error('media-image-matcher saknar /logo och behöver uppdateras');
    return v;
  }

  // ---------- one title ----------
  const lines = new Map();            // id -> the line in the list
  function suggest(d) {
    const ranked = rankLogos(d, d.candidates, settings), pick = ranked[0] && !ranked[0].j.reject ? ranked[0] : null;
    const same = !!pick && sameLogo(d.current?.seen, pick.seen);
    const status = !pick ? 'none' : same ? 'same' : d.current ? 'change' : 'new';
    return { ranked, pick, status };
  }
  function line(d) {
    const { pick, status } = suggest(d);
    lines.set(d.id, { id: d.id, name: d.name, year: d.year, type: d.type, at: d.at, status, unsure: !!pick?.j.unsure, current: d.current,
      pick: pick && { url: pick.url, key: keyOf(pick.url), thumb: pick.thumb, lang: pick.lang, provider: pick.provider, seen: pick.seen } });
  }
  async function look(item, rules) {
    const found = await find(item);
    const likely = c => { const i = [...settings.ownLanguages, 'en', null, found.originalLanguage].indexOf(c.lang || null); return i < 0 ? 9 : i; };
    const candidates = [...new Map(found.candidates.map(c => [c.url, c])).values()]
      .sort((a, b) => likely(a) - likely(b) || (b.votes || 0) - (a.votes || 0)).slice(0, MAX_CANDIDATES);
    const seen = candidates.length ? await ask({ urls: candidates.map(c => c.url) }) : {};
    let current = null;
    const tag = item.imageTags?.Logo;
    if (tag) {
      const r = await media.fetchImage(item.id, 'Logo', 0, { tag });
      const image = r.ok ? Buffer.from(await r.arrayBuffer()).toString('base64') : null;
      current = { tag, seen: image ? (await ask({ images: { current: image } })).current : null };
    }
    const d = { id: item.id, name: item.name, year: item.year, type: item.type, at: Date.now(), rules,
      englishName: found.englishName, originalName: found.originalName, originalLanguage: found.originalLanguage,
      libraryLanguage: media.metadataLanguage ? await media.metadataLanguage(item.id).catch(() => null) : null,
      current, candidates: candidates.map(c => ({ ...c, seen: seen[c.url] || null })) };
    write(fileOf(item.id), d);
    line(d);
    changed(item.id);
  }

  // ---------- the library ----------
  let job = { running: false, done: 0, total: 0, failed: 0, stopped: false, error: null, finished: null };
  async function run() {
    if (job.running) return;
    const mine = job = { running: true, done: 0, total: 0, failed: 0, stopped: false, error: null, finished: null };
    try {
      const rules = await rulesNow(), items = (await media.listItems({ kinds: ['movie', 'series'] })).filter(i => i.providerIds.tmdb);
      const todo = items.filter(i => {
        const d = read(fileOf(i.id));
        return !d || d.rules !== rules || (d.current?.tag || null) !== (i.imageTags?.Logo || null) || Date.now() - d.at > KEEP_DAYS * 864e5;
      });
      // Titles that are gone, but never on an empty list
      const live = new Set(items.map(i => i.id));
      if (items.length) for (const id of [...lines.keys()]) if (!live.has(id)) { lines.delete(id); fs.rmSync(fileOf(id), { force: true }); }
      mine.total = todo.length;
      let inARow = 0;
      for (const it of todo) {
        if (mine.stopped) break;
        try { await look(it, rules); inARow = 0; }
        catch (e) {
          log.error(`logo ${it.name}: ${e.message}`);
          mine.failed++;
          if (++inARow >= 5) throw new Error('fem titlar i rad misslyckades, senast: ' + e.message);
        }
        mine.done++;
      }
    } catch (e) { mine.error = e.message; log.error('logos: ' + e.message); }
    mine.running = false; mine.finished = Date.now();
  }
  async function again(id) {
    const item = await media.getItem(id);
    if (!item?.providerIds.tmdb) return null;
    await look(item, await rulesNow());
    return detail(id);
  }

  function detail(id) {
    const d = read(fileOf(id));
    if (!d) return null;
    const { ranked, pick, status } = suggest(d);
    const { candidates: _, ...rest } = d;
    return { ...rest, status, pick: pick && { url: pick.url, key: keyOf(pick.url) }, choice: choices[id] || null, candidates: ranked.map(({ j, ...c }) => ({ ...c, key: keyOf(c.url), reject: j.reject || null, unsure: !!j.unsure })) };
  }
  /** What the one-tone versions of the title's logo are made from. A title that waits for a decision gets them from the suggestion.
   *  url = as if that candidate were chosen, 'current' = as if the one that is there were kept */
  function bakeSources(id, url) {
    const d = read(fileOf(id)), c = choices[id];
    if (!d || (!url && c && c.url === null)) return [];                           // no logo is wanted
    const { pick, status } = suggest(d), keep = url === 'current', mine = (keep ? c?.changed : url || c?.changed) && d.candidates.find(x => x.url === (keep || !url ? c.url : url));
    const main = mine || (!keep && !c && pick && status !== 'same' ? pick : d.current && { tag: d.current.tag, seen: d.current.seen });
    return bakeable(d, d.candidates, main && (main.url ? { url: main.url, seen: main.seen } : main), settings);
  }
  function change(body) {
    settings = readSettings(body, settings);
    write(SETTINGS, settings);
    loadLines();
    return settings;
  }
  function loadLines() {
    for (const f of fs.readdirSync(ROOT)) {
      const d = /^[0-9a-f]+\.json$/.test(f) && read(path.join(ROOT, f));
      if (d?.candidates) line(d);
    }
  }
  loadLines();

  // ---------- writing to the media server ----------
  const writing = new Set();
  const tagOf = async id => (await media.getItem(id))?.imageTags?.Logo || null;
  async function alone(id, act) {
    if (writing.has(id)) throw new Error('logotypen sparas redan');
    writing.add(id);
    try { return await act(); } finally { writing.delete(id); }
  }
  /** What is there now, to know it again: the stored answer follows along, so the title isn't searched again for our own change */
  async function follow(id, tag, seen) {
    const d = read(fileOf(id));
    if (!d) return;
    d.current = tag ? { tag, seen } : null;
    write(fileOf(id), d); line(d);
  }
  async function keepCopy(id, tag) {
    if (!tag) return null;
    const r = await media.fetchImage(id, 'Logo', 0, { tag });
    if (!r.ok) throw new Error('den nuvarande logotypen kunde inte sparas undan (' + r.status + ')');
    const type = (r.headers.get('content-type') || 'image/png').split(';')[0], file = `${id}-${Date.now()}`;
    fs.writeFileSync(path.join(BACKUP, file), Buffer.from(await r.arrayBuffer()));
    return { file, type };
  }
  /** url = one of the title's candidates, null for no logo at all, or 'current' to keep the one that is there */
  const take = (id, url) => alone(id, async () => {
    const d = read(fileOf(id)), c = url && url !== 'current' ? d?.candidates.find(x => x.url === url) : null;
    if (url && url !== 'current' && !c) throw new Error('logotypen finns inte bland förslagen');
    const tag = await tagOf(id), had = choices[id];
    if (url === 'current' || (!url && !tag)) {                            // nothing to write
      choices[id] = had?.changed ? { ...had, at: Date.now() } : { url, tag, at: Date.now(), before: null, changed: false };
      saveChoices(); changed(id); return choices[id];
    }
    const data = c && await crop(url);                                    // before anything is changed
    // The copy is of what was there before the first choice, so that undoing twice doesn't bring back our own
    const before = had?.changed ? had.before : await keepCopy(id, tag);
    // Noted before it is written, so that the copy is found again whatever happens in between
    choices[id] = { url, tag: null, at: Date.now(), before, changed: true }; saveChoices();
    try { if (data) await media.setImage(id, 'Logo', data, 'image/png'); else await media.deleteImage(id, 'Logo', 0); }
    catch (e) { if (had) choices[id] = had; else delete choices[id]; saveChoices(); throw e; }
    const now = await tagOf(id);
    if (!!now !== !!data) throw new Error('Jellyfin sparade inte ändringen');
    const s = c?.seen;
    // As it looks without its border
    await follow(id, now, s && !s.empty ? { ...s, width: s.box[2], height: s.box[3], box: [0, 0, s.box[2], s.box[3]] } : s);
    choices[id].tag = now; saveChoices(); changed(id);
    return choices[id];
  });
  /** Back to how it was before take(). The title is then open for a new decision */
  const undo = id => alone(id, async () => {
    const c = choices[id];
    if (!c) return { undone: false };
    if (c.changed) {
      const copy = c.before && fs.readFileSync(path.join(BACKUP, c.before.file));
      if (copy) await media.setImage(id, 'Logo', copy, c.before.type);
      else if (await tagOf(id)) await media.deleteImage(id, 'Logo', 0);
      const tag = await tagOf(id);
      await follow(id, tag, copy ? (await ask({ images: { copy: copy.toString('base64') } }).catch(() => ({}))).copy || null : null);
    }
    delete choices[id]; saveChoices(); changed(id);
    return { undone: true };
  });
  /** After the server has changed the title: if our logo was replaced or removed, it is put back */
  async function check(id) {
    const c = choices[id];
    if (!c?.changed || writing.has(id)) return { status: 'none' };
    const tag = await tagOf(id);
    if (tag === c.tag) return { status: 'ok' };
    return alone(id, async () => {
      const data = c.url && await crop(c.url);
      if (data && tag) {                                                  // the same file can have got a new tag
        const r = await media.fetchImage(id, 'Logo', 0, { tag });
        if (r.ok && Buffer.from(await r.arrayBuffer()).equals(data)) { c.tag = tag; saveChoices(); return { status: 'ok' }; }
      }
      if (data) await media.setImage(id, 'Logo', data, 'image/png'); else await media.deleteImage(id, 'Logo', 0);
      c.tag = await tagOf(id); saveChoices();
      log.log(`Logotypen lades tillbaka: ${lines.get(id)?.name || id}`);
      return { status: 'restored' };
    });
  }

  return { run, again, bakeSources, detail, change, take, undo, check, crop, choices, stop: () => { job.stopped = true; }, job: () => job, lines,
    /** The language the title's name should be in */
    wanted: id => { const l = read(fileOf(id))?.originalLanguage; return settings.ownLanguages.includes(l) ? l : 'en'; },
    candidate: (id, n) => read(fileOf(id))?.candidates.find(c => keyOf(c.url) === n) || null,
    list: () => ({ settings, job, items: [...lines.values()].sort((a, b) => a.name.localeCompare(b.name, 'sv')) }) };
}

module.exports = { createLogos, keyOf, bakeable, rankLogos, sameLogo, alike, DEFAULTS };
