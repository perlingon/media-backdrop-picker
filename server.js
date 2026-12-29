// Backdrop-väljare för Jellyfin – textlösa backdrops från TMDB + overrides via webb-GUI
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT || '3000');
const JF = process.env.JF_BASE || 'http://192.168.50.202:8096';
const JELLYFIN_API_KEY = (()=>{ try { return JSON.parse(require("fs").readFileSync("/jf/jellyfin.json","utf8")).api_key; } catch(e) { return process.env.JELLYFIN_API_KEY; } })();
const USER = process.env.JELLYFIN_USER;
const TMDB = process.env.TMDB_KEY;
const TMDB_API = process.env.TMDB_BASE || 'https://api.themoviedb.org';
const COUNT = parseInt(process.env.COUNT || '3');          // antal backdrops per titel
const FIRST_SIZE = process.env.FIRST_SIZE || 'original';   // storlek på första backdropen
const EXTRA_SIZE = process.env.EXTRA_SIZE || 'w1280';      // storlek på övriga
const DIR = process.env.DATA_DIR || '/w';
const PICKER_KEY = process.env.PICKER_KEY || '';           // delad nyckel för /plugin/* (header X-Picker-Key)
const STATE = path.join(DIR, 'textless-backdrops-state.json');
const OVRF = path.join(DIR, 'overrides.json');
const REVF = path.join(DIR, 'reviewed.json');             // titlar du markerat som klara
const CACHE = path.join(DIR, 'cache');                      // förminskade kopior av Jellyfins backdrops
const WARM = process.env.WARM !== '0';                      // förladda alla bilder i bakgrunden
const BIG = 1280, SMALL = 200;
fs.mkdirSync(CACHE, { recursive: true });

for (const [k, v] of Object.entries({ JELLYFIN_API_KEY, JELLYFIN_USER: USER, TMDB_KEY: TMDB })) {
  if (!v) { console.error('Saknar miljövariabel ' + k); process.exit(1); }
}

const media = require('./adapters/adapter').createAdapter(process.env.MEDIA_SERVER || 'jellyfin',
  { base: JF, token: JELLYFIN_API_KEY, user: USER, client: 'backdrop-picker', device: process.env.DEVICE_NAME || 'picker' });
const BEARER = TMDB.startsWith('eyJ');
const load = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const save = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2));
const setState = (id, v) => { const st = load(STATE); st[id] = v; save(STATE, st); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rank = (a, b) => (b.vote_count - a.vote_count) || (b.vote_average - a.vote_average) || (b.width - a.width);
const tmdbImg = (p, size) => /^https?:/.test(p) ? p : `https://image.tmdb.org/t/p/${size}${p}`;

const tmdbCache = new Map();
async function tmdbImages(type, id, langs) {
  const key = `${type}/${id}/${langs}`, hit = tmdbCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.data;
  const url = `${TMDB_API}/3/${type}/${id}/images?include_image_language=${langs}` + (BEARER ? '' : `&api_key=${TMDB}`);
  const r = await fetch(url, { headers: BEARER ? { Authorization: 'Bearer ' + TMDB } : {} });
  if (!r.ok) throw new Error('TMDB ' + r.status);
  const data = await r.json();
  tmdbCache.set(key, { at: Date.now(), data });
  return data;
}

// ---------- Mediaserver (allt går via adaptern) ----------
const backdropsOf = async id => (await media.getImages(id, 'Backdrop')).map(i => ({ index: i.index, tag: i.tag }));
const backdropCount = async id => (await backdropsOf(id)).length;

// ---------- Bildcache ----------
const cacheFile = (id, idx, tag, w) => path.join(CACHE, `${id}_${idx}_${tag}_${w}.jpg`);
async function getThumb(id, idx, tag, w) {
  const f = tag && cacheFile(id, idx, tag, w);
  if (f && fs.existsSync(f)) return fs.readFileSync(f);
  const r = await fetch(media.imageUrl(id, 'Backdrop', idx, { maxWidth: w, quality: 80, tag }));
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  if (f) fs.writeFileSync(f, buf);
  return buf;
}
function purgeCache(id) {
  for (const f of fs.readdirSync(CACHE)) if (f.startsWith(id + '_')) { try { fs.unlinkSync(path.join(CACHE, f)); } catch {} }
}
async function warmItem(id) {
  for (const b of await backdropsOf(id)) await getThumb(id, b.index, b.tag, b.index === 0 ? BIG : SMALL);
}
async function refreshCache(id) { purgeCache(id); try { await warmItem(id); } catch {} }

let warm = { running: false, done: 0, total: 0 };
async function runWarm() {
  if (warm.running) return;
  warm = { running: true, done: 0, total: 0, started: Date.now() };
  try {
    const items = await getItems(true);
    warm.total = items.length;
    let i = 0;
    const worker = async () => { while (i < items.length) { const it = items[i++]; try { await warmItem(it.id); } catch {} warm.done++; } };
    await Promise.all([worker(), worker(), worker()]);
  } catch (e) { console.error('Förladdning:', e.message); }
  warm.running = false; warm.finished = Date.now();
  console.log(`Förladdning klar: ${warm.done}/${warm.total}`);
}
const delBackdrop = (id, i) => media.deleteImage(id, 'Backdrop', i);
const download = (id, p, size) => media.addImageFromUrl(id, 'Backdrop', tmdbImg(p, size));

let itemsCache = null, itemsAt = 0, itemsById = new Map();
async function getItems(force) {
  if (!force && itemsCache && Date.now() - itemsAt < 10 * 60e3) return itemsCache;
  itemsCache = (await media.listItems({ kinds: ['movie', 'series'] }))
    .map(i => ({ id: i.id, name: i.name, year: i.year, type: i.type, tmdb: i.providerIds.tmdb || null, added: i.added || null, tag: i.backdropTags?.[0] || null }));
  itemsById = new Map(itemsCache.map(i => [i.id, i]));
  itemsAt = Date.now();
  return itemsCache;
}
const tmdbType = it => it.type === 'Series' ? 'tv' : 'movie';
const overrideFor = (it, ovr) => ovr[it.name] || (it.tmdb && ovr[it.tmdb]) || null;
function needsWork(it, state, ovr, rev = load(REVF)) {
  if (!it.tmdb) return false;
  const st = state[it.id], ov = overrideFor(it, ovr);
  if (rev[it.id] && !ov) return false;               // markerad som klar – rör inte
  if (!st) return true;
  if (ov && (!Array.isArray(st) || st[0] !== ov)) return true;
  return false;
}

const bdLang = i => i.provider === 'TheTVDB' ? null : (i.language || null);
const TEXT_MIN = parseFloat(process.env.TEXT_MIN || '0.03');
const textCache = new Map();
async function textAreas(urls) {
  const need = [...new Set(urls)].filter(u => !textCache.has(u)), out = {};
  if (need.length) {
    try {
      const r = await fetch(MATCHER + '/text', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: need }), signal: AbortSignal.timeout(300000) });
      if (!r.ok) throw new Error('matcher ' + r.status);
      const j = (await r.json()).text || {};
      need.forEach(u => { if (j[u]) textCache.set(u, j[u][0]); });
    } catch (e) { console.error('text', e.message); }
  }
  urls.forEach(u => { if (textCache.has(u)) out[u] = textCache.get(u); });
  return out;
}
const TEXT_TMDB_MAX = parseFloat(process.env.TEXT_TMDB_MAX || '0.005');
async function guessTextless(paths) {
  const urls = paths.map(p => tmdbImg(p, 'w780')), a = await textAreas(urls);
  return new Set(paths.filter((p, i) => a[urls[i]] != null && a[urls[i]] < TEXT_TMDB_MAX));
}
async function fixTvdbLang(list, urlKey, langKey) {
  const tv = list.filter(x => x.provider === 'TheTVDB' && x.group !== 'still');
  if (!tv.length) return;
  const a = await textAreas(tv.map(x => x[urlKey]));
  tv.forEach(x => { const v = a[x[urlKey]]; if (v != null) x[langKey] = v >= TEXT_MIN ? (x._rawLang || 'en') : null; });
}
const extraCache = new Map();
async function extraBackdrops(it) {
  const hit = extraCache.get(it.id);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.list;
  let list = [];
  try {
    const r = media.remoteImages ? await media.remoteImages(it.id, 'Backdrop') : [];
    list = r.filter(i => i.provider !== 'TheMovieDb').map(i => ({
      file_path: i.url, iso_639_1: bdLang(i), _rawLang: i.language || null, vote_count: i.votes, vote_average: i.rating,
      width: i.width, height: i.height, provider: i.provider,
      thumb: i.thumb || (i.url.includes('/fanart/') ? i.url.replace('/fanart/', '/preview/') : null) }));
  } catch (e) { console.error('extra backdrops', it.name, e.message); }
  await fixTvdbLang(list, 'file_path', 'iso_639_1');
  extraCache.set(it.id, { at: Date.now(), list });
  return list;
}
const withExtras = (d, extra) => ({ ...d, backdrops: [...(d.backdrops || []), ...extra] });

// Önskad lista: [override, ...bästa textlösa], max count (standard COUNT).
// Hela den rangordnade listan sparas också, så att /plugin/backdrops kan svara med fler bilder utan matcher-anrop.
const RANKEDF = path.join(DIR, 'ranked-backdrops.json');
const RANKED_MAX = parseInt(process.env.RANKED_MAX || '30');
async function wantedPaths(it, count = COUNT) {
  const ov = overrideFor(it, load(OVRF));
  const extra = await Promise.race([extraBackdrops(it), sleep(20000).then(() => [])]);
  const data = withExtras(await tmdbImages(tmdbType(it), it.tmdb, 'null'), extra.filter(x => x.iso_639_1 === null));
  const tAll = await tmdbImages(tmdbType(it), it.tmdb, 'null,en,sv').catch(() => ({}));
  const tg = await Promise.race([guessTextless((tAll.backdrops || []).filter(b => b.iso_639_1 !== null).map(b => b.file_path).slice(0, 40)),
    sleep(60000).then(() => new Set())]).catch(() => new Set());
  data.backdrops.push(...(tAll.backdrops || []).filter(b => tg.has(b.file_path)).map(b => ({ ...b, iso_639_1: null })));
  let paths = (data.backdrops || []).filter(x => x.iso_639_1 === null).sort(rank).map(p => p.file_path);
  if (it.type === 'Series') {
    try { const sp = (await singleSeason(it).catch(() => false)) ? {} : await seasonalFor(it); const free = paths.filter(p => !sp[p]); if (free.length) paths = [...free, ...paths.filter(p => sp[p])]; }
    catch (e) { console.error('seasonal', e.message); }
  }
  const li = await lightOf(paths);
  if (ov) paths = [ov, ...paths.filter(p => p !== ov)];
  try {
    const allData = await tmdbImages(tmdbType(it), it.tmdb, 'null,en,sv').then(x => withExtras(x, extra)).catch(() => data);
    const texted = (allData.backdrops || []).filter(b => b.iso_639_1 !== null && !tg.has(b.file_path)).map(b => b.file_path).slice(0, 40);
    const g = await dupGroupsOf([...paths.slice(0, 60), ...texted]);
    if (g) {
      const txtG = new Set(texted.map(q => g[q] ?? q));
      const freeG = new Set(paths.filter(q => !/thetvdb\.com/.test(q)).map(q => g[q] ?? q));
      paths = paths.filter(p => p === ov || !(/thetvdb\.com/.test(p) && txtG.has(g[p] ?? p) && !freeG.has(g[p] ?? p)));
      const votes = Object.fromEntries((allData.backdrops || []).map(b => [b.file_path, b.vote_count || 0]));
      const gs = {};
      for (const p of paths) { const k = g[p] ?? p; gs[k] = gs[k] || { v: 0, n: 0 }; gs[k].v += votes[p] || 0; gs[k].n++; }
      for (const p of texted) { const k = g[p] ?? p; if (gs[k]) gs[k].v += votes[p] || 0; }   // texted copies lend their votes
      const ppl2 = (await peopleOf(paths.slice(0, 80)).catch(() => null)) || {};
      const pop = p => { const x = gs[g[p] ?? p]; return x.v + POP_BONUS * (x.n - 1); };
      const sp2 = it.type === 'Series' ? await seasonalFor(it).catch(() => ({})) : {};
      const one = await singleSeason(it).catch(() => false);
      const idx = new Map(paths.map((p, i) => [p, i]));
      const rest = paths.filter(p => p !== ov), anyFree = rest.some(p => !sp2[p]);
      const ep2 = it.type === 'Series' ? await episodesFor(it).catch(() => ({})) : {};
      const used2 = it.type === 'Series' ? await usedPathsFor(it).catch(() => new Set()) : new Set();
      const widths = Object.fromEntries((data.backdrops || []).map(b => [b.file_path, b.width || 0]));
      const members = {}; for (const p of paths) (members[g[p] ?? p] = members[g[p] ?? p] || []).push(p);
      const grpHas = (p, f) => members[g[p] ?? p].some(f);
      const ka2 = it.type === 'Series' ? await keyartFor(it).catch(() => ({})) : {};
      const kaG = new Set(Object.keys(ka2).map(q => g[q] ?? q));
      const isKA = p => kaG.has(g[p] ?? p);
      const spG = new Set(Object.keys(sp2).map(q => g[q] ?? q));
      const tier = p => grpHas(p, q => ep2[q]) ? 2 : (grpHas(p, q => used2.has(q)) || (spG.has(g[p] ?? p) && !isKA(p) && !one)) ? 1 : 0;
      const val = p => pop(p) + RES_BONUS(Math.max(...members[g[p] ?? p].map(q => widths[q] || 0)))
        + PEOPLE_BONUS(members[g[p] ?? p].reduce((m, q) => ppl2[q] == null ? m : Math.max(m ?? -1, ppl2[q]), null))
        + (isKA(p) ? KEYART_BONUS : 0);
      const last = p => light.last(li[members[g[p] ?? p].find(q => li[q] != null)]);
      rest.sort((a, b) => (tier(a) - tier(b)) || (last(a) - last(b)) || (val(b) - val(a)) || ((widths[b] || 0) - (widths[a] || 0)) || (idx.get(a) - idx.get(b)));
      paths = ov ? [ov, ...rest] : rest;
      const seen = new Set(); paths = paths.filter(p => { const k = g[p] ?? p; if (seen.has(k)) return false; seen.add(k); return true; });
    }
  } catch (e) { console.error('dupes', e.message); }
  const size = Object.fromEntries((data.backdrops || []).map(b => [b.file_path, [b.width || null, b.height || null]]));
  const ranked = load(RANKEDF);
  ranked[it.id] = { at: Date.now(), list: paths.slice(0, RANKED_MAX).map(p => ({ path: p, w: (size[p] || [])[0] || null, h: (size[p] || [])[1] || null })) };
  save(RANKEDF, ranked);
  return paths.slice(0, count);
}

// Skriver backdrops i exakt den här ordningen: tar bort alla och laddar ned en i taget, första i full storlek.
// Ordningen måste finnas i filerna (backdrop.jpg, backdrop1.jpg, ...), inte bara i Jellyfins databas: att
// flytta en bild med /Index ändrar inte filnamnen, och nästa gång Jellyfin läser om mappen kan den gamla
// ordningen komma tillbaka (Challengers 2026-12-18). Taggen för backdrop 0 sparas, så att checkItem ser
// om ordningen ändras efteråt.
async function writePaths(it, paths) {
  const n = await backdropCount(it.id);
  for (let i = n - 1; i >= 0; i--) await delBackdrop(it.id, i);
  for (let i = 0; i < paths.length; i++) await download(it.id, paths[i], i === 0 ? FIRST_SIZE : EXTRA_SIZE);
  setState(it.id, paths);
  try {
    const imgs = await media.getImages(it.id, 'Backdrop');
    if (imgs.length) { const seen = load(SEENF); seen[it.id] = `${imgs[0].tag}|${paths[0]}`; save(SEENF, seen); }
  } catch {}
  await refreshCache(it.id);
  itemsAt = 0;                                        // listan ska få bildens nya tagg
  imagesChanged(it.id);
  return { status: 'ok', paths };
}

// Full ersättning med väljarens önskade lista
async function fullApply(it, count = COUNT) {
  const paths = await wantedPaths(it, count);
  if (!paths.length) { setState(it.id, 'none'); return { status: 'none' }; }
  return writePaths(it, paths);
}

// Override: overriden först, sedan resten av det sparade valet (ingen ny rangordning, inga matcher-anrop)
async function setFirst(it, ov) {
  const st = load(STATE)[it.id];
  if (!Array.isArray(st) || !st.length) return fullApply(it);
  return writePaths(it, [ov, ...st.filter(p => p !== ov)].slice(0, COUNT));
}

// ---------- Önskad ljusstyrka (light.js) ----------
const light = require('./light').createLight({ matcher: process.env.MATCHER_URL || 'http://192.168.50.202:3011', dir: DIR });
/** { path: mätningen från light.js } för TMDB-sökvägar och URL:er */
async function lightOf(paths) {
  const got = await light.of(paths.map(p => tmdbImg(p, 'w300')));
  return Object.fromEntries(paths.map(p => [p, got[tmdbImg(p, 'w300')]]).filter(([, v]) => v != null));
}

// ---------- Logotyper (logos.js) ----------
const FANART_LOGOS = ['hdmovielogo', 'movielogo', 'hdtvlogo', 'clearlogo'];
async function logosOf(item) {
  const kind = item.kind === 'series' ? 'tv' : 'movie', { tmdb, tvdb } = item.providerIds;
  const [d, others, fanart] = await Promise.all([
    tmdbGet(`/3/${kind}/${tmdb}?append_to_response=images`),              // utan språk: logotyper på alla språk, och den engelska titeln
    Promise.race([media.remoteImages ? media.remoteImages(item.id, 'Logo') : [], sleep(20000).then(() => [])]).catch(() => []),
    (kind === 'tv' ? fanartTv(tvdb) : fanartMovie(tmdb)).catch(() => null)]);
  const candidates = [
    // SVG finns också som PNG på samma adress
    ...(d.images?.logos || []).map(l => { const p = l.file_path.replace(/\.svg$/, '.png');
      return { url: tmdbImg(p, 'original'), thumb: tmdbImg(p, 'w500'), lang: l.iso_639_1 || null, provider: 'TheMovieDb', votes: l.vote_count || 0 }; }),
    ...FANART_LOGOS.flatMap(k => fanart?.[k] || []).filter(l => /^https:/.test(l.url)).map(l => ({ url: l.url, thumb: l.url.replace('/fanart/', '/preview/'),
      lang: l.lang && l.lang !== '00' ? l.lang : null, provider: 'Fanart', votes: parseInt(l.likes) || 0 })),
    ...others.filter(l => !['TheMovieDb', 'Fanart'].includes(l.provider)).map(l => ({ url: l.url, thumb: l.thumb || l.url, lang: l.language, provider: l.provider, votes: l.votes })),
  ];
  return { englishName: d.title || d.name || null, originalName: d.original_title || d.original_name || null, originalLanguage: d.original_language || null, candidates };
}
const logos = require('./logos').createLogos({ media, matcher: process.env.MATCHER_URL || 'http://192.168.50.202:3011', dir: DIR, find: logosOf, changed: id => bakes.changed(id) });
const bakes = require('./bakes').createBakes({ media, matcher: process.env.MATCHER_URL || 'http://192.168.50.202:3011', dir: DIR, sources: logos.bakeSources });

// ---------- Färdiga bilder och masker till klienterna (masks.js) ----------
const { createMasks, layoutsIn, variantOf } = require('./masks');
let recipeCache = null;            // recipe() fills it
const masks = process.env.MASKS === '0' ? null
  : createMasks({ media, layouts: () => recipeCache?.layouts || null, client: () => recipeCache?.client || null,
    recipeChanged: async () => { if (recipeCache) recipeCache.at = 0; await recipe(); }, matcher: process.env.MATCHER_URL || 'http://192.168.50.202:3011', dir: DIR,
    thumbs: { owns: item => thumbs.owns(item), settle: item => thumbs.settle(item) } });

// ---------- Thumbs av backdrop och logotyp (thumbs.js) ----------
const thumbs = require('./thumbs').createThumbs({ media, matcher: process.env.MATCHER_URL || 'http://192.168.50.202:3011', dir: DIR, finished: id => isFinished(id),
  logoOf: async item => {
    await bakes.make(item.id);
    const f = bakes.file(item.id, 'dark');                  // media-image-matcher vänder den själv på ljusa bilder
    return f && { version: f.version, data: fs.readFileSync(f.file) };
  },
  ...(masks && { mirrored: masks.mirrored }), written: id => { itemsAt = 0; masks?.changed(id); } });
/** Bilderna till en titel har ändrats: masken och thumben räknas om om de behöver det */
const imagesChanged = id => { masks?.changed(id); thumbs.changed(id); };

// ---------- Bakgrundsjobb per titel ----------
const busy = new Set(), lastResult = {};
function startJob(it, fn) {
  if (busy.has(it.id)) return false;
  busy.add(it.id);
  fn().then(r => { lastResult[it.id] = { ...r, at: Date.now() }; })
    .catch(e => { console.error(it.name, e.message); lastResult[it.id] = { status: 'error', error: e.message, at: Date.now() }; })
    .finally(() => { busy.delete(it.id); thumbs.changed(it.id); });
  return true;
}

// ---------- Batchkörning ----------
let job = { running: false, done: 0, total: 0, log: [] };
async function runBatch() {
  if (job.running) return;
  job = { running: true, done: 0, total: 0, log: [], started: Date.now() };
  try {
    const items = await getItems(true);
    const state = load(STATE), ovr = load(OVRF);
    const rev = load(REVF);
    const todo = items.filter(it => needsWork(it, state, ovr, rev));
    job.total = todo.length;
    for (const it of todo) {
      if (job.stopped) break;
      if (busy.has(it.id)) { job.done++; continue; }
      busy.add(it.id);
      try {
        const r = await fullApply(it);
        job.log.push(`${r.status === 'ok' ? '✔' : '–'} ${it.name}${r.status === 'none' ? ' (ingen textlös)' : ''}`);
      } catch (e) { job.log.push(`✘ ${it.name}: ${e.message}`); }
      finally { busy.delete(it.id); }
      job.done++;
      if (job.log.length > 200) job.log.shift();
      await sleep(120);
    }
    // Säsonger i batchkörningen: alla serier, men bara säsonger som saknar backdrop (även nya säsonger i gamla serier)
    if (process.env.SEASONS !== '0' && !job.stopped) {
      const series = items.filter(it => it.type === 'Series');
      job.total += series.length;
      for (const it of series) {
        if (job.stopped) break;
        try {
          const r = await fillSeasons(it.id);
          if (r.filled) job.log.push(`✔ ${it.name}: ${r.filled} säsong${r.filled > 1 ? 'er' : ''}`);
        } catch (e) { job.log.push(`✘ ${it.name} (säsonger): ${e.message}`); }
        job.done++;
        if (job.log.length > 200) job.log.shift();
      }
    }
  } catch (e) { job.log.push('Fel: ' + e.message); }
  job.running = false; job.finished = Date.now();
  console.log(`Batch klar: ${job.done}/${job.total}`);
}

// ---------- Skanna: backdrops till nya titlar, sedan logotyper, masker och thumbs ----------
let scan = { running: false, phase: null, stopped: false, error: null, finished: null };
async function runScan() {
  if (scan.running) return;
  const mine = scan = { running: true, phase: 'backdrops', stopped: false, error: null, finished: null };
  try {
    await runBatch();
    while (job.running) await sleep(1000);                       // en körning som redan var igång
    if (!mine.stopped) { mine.phase = 'logos'; await logos.run(); while (logos.job().running) await sleep(1000); mine.error = logos.job().error; }
    if (!mine.stopped) { mine.phase = 'bakes'; await bakes.run([...logos.lines.keys()]); mine.error ||= bakes.job().error; }
    if (!mine.stopped && masks) { mine.phase = 'masks'; await masks.sweep(); while (!mine.stopped && masks.status().pass?.running) await sleep(1000); }
    if (!mine.stopped && thumbs.active()) { mine.phase = 'thumbs'; await thumbs.run(); while (thumbs.job().running) await sleep(1000); mine.error ||= thumbs.job().error; }
  } catch (e) { mine.error = e.message; console.error('skanning', e.message); }
  mine.running = false; mine.phase = null; mine.finished = Date.now();
}
function stopScan() {
  scan.stopped = true;
  if (scan.phase === 'backdrops') job.stopped = true;
  if (scan.phase === 'logos') logos.stop();
  if (scan.phase === 'bakes') bakes.stop();
  if (scan.phase === 'masks') masks?.stop();
  if (scan.phase === 'thumbs') thumbs.stop();
}
/** Den schemalagda uppgiften i Jellyfin: masker, och sedan de thumbs som saknas eller blivit gamla */
async function masksThenThumbs() {
  await getItems().catch(() => {});                   // thumbs behöver veta vilka titlar som är klara
  await masks?.sweep();
  while (masks?.status().pass?.running) await sleep(1000);
  if (masks?.status().pass?.stopped || !thumbs.active()) return;
  await thumbs.run();
}
function scanStatus() {
  const p = { backdrops: job, logos: logos.job(), bakes: bakes.job(), masks: masks?.status().pass, thumbs: thumbs.job() }[scan.phase];
  return { ...scan, done: p?.done || 0, total: p?.total || 0, last: scan.finished || Math.max(0, ...[...logos.lines.values()].map(l => l.at || 0)) || null };
}

// ---------- Titlarna i Översikt och Förslag ----------
const DONEF = path.join(DIR, 'taken.json');               // titlar du har sparat: hur det var innan, för Ångra
const LATERF = path.join(DIR, 'later.json');              // titlar du sparat till senare
/** new = nytt logotypförslag att ta ställning till, help = ingen bild dög, wait = inte färdigskannad, done = klar */
function stateOf(it, backdrop, line, reviewed) {
  if (!it.tmdb) return reviewed ? 'done' : 'help';
  if (backdrop === 'pending' || !line) return 'wait';
  if (logos.choices[it.id]) return 'done';
  if (line.status === 'change' || line.status === 'new') return 'new';
  return (line.status === 'none' && line.current) || (backdrop === 'none' && !reviewed) ? 'help' : 'done';
}
/** Som load, men läser bara om filen när den ändrats. Svaret delas och får inte ändras */
const peeked = new Map();
function peek(f) {
  const at = fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs;
  if (peeked.get(f)?.at !== at || !at) peeked.set(f, { at, data: load(f) });
  return peeked.get(f).data;
}
/** Är allt avgjort för titeln? Den räknas som klar i Översikt, och bilderna håller inte på att bytas */
function isFinished(id) {
  const it = itemsById.get(id);
  if (!it || busy.has(id)) return false;
  const rev = peek(REVF), state = peek(STATE);
  return stateOf(it, state[id] === 'none' ? 'none' : needsWork(it, state, peek(OVRF), rev) ? 'pending' : 'done', logos.lines.get(id), !!rev[id]) === 'done';
}
async function titles() {
  const state = load(STATE), ovr = load(OVRF), rev = load(REVF), later = load(LATERF);
  return (await getItems()).map(it => {
    const backdrop = !it.tmdb ? 'noid' : state[it.id] === 'none' ? 'none' : needsWork(it, state, ovr, rev) ? 'pending' : 'done';
    const line = logos.lines.get(it.id), choice = logos.choices[it.id];
    return { id: it.id, name: it.name, year: it.year, type: it.type, added: it.added, tag: it.tag, backdrop, busy: busy.has(it.id), override: !!overrideFor(it, ovr),
      logo: choice ? 'taken' : line?.status || null, unsure: !choice && !!line?.unsure, state: stateOf(it, backdrop, line, !!rev[it.id]), later: later[it.id] || null };
  });
}
function chooseBackdrop(it, p) {
  const ovr = load(OVRF); delete ovr[it.tmdb]; delete ovr[it.name]; if (p !== 'auto') ovr[it.name] = p; save(OVRF, ovr);
  startJob(it, () => p === 'auto' ? fullApply(it) : setFirst(it, p));
}
const setReviewed = (id, on) => { const rev = load(REVF); if (on) rev[id] = rev[id] || new Date().toISOString(); else delete rev[id]; save(REVF, rev); };
/** Jellyfin kan ge backdropen en ny tagg när en annan bild sparas */
const rewritten = id => { itemsAt = 0; imagesChanged(id); };
/** "Spara": logotypen sparas, en annan backdrop läggs först om en valts, och titeln är klar */
async function takeTitle(it, { logo, backdrop, thumb }) {
  if (backdrop && busy.has(it.id)) throw new Error('titeln uppdateras redan');
  if (thumb?.url && !(await foundThumbs(await media.getItem(it.id))).some(f => f.url === thumb.url)) throw new Error('thumben finns inte bland dem som hittats');
  if (thumb) thumbs.choose(it.id, thumb);
  const st = load(STATE)[it.id], was = { reviewed: !!load(REVF)[it.id], override: overrideFor(it, load(OVRF)), paths: Array.isArray(st) ? st : null };
  if (logo !== undefined) {
    const c = logo && logo !== 'current' ? logos.candidate(it.id, logo) : null;
    if (logo && logo !== 'current' && !c) throw new Error('logotypen finns inte bland förslagen');
    await logos.take(it.id, c ? c.url : logo);
    rewritten(it.id);
  }
  if (backdrop) chooseBackdrop(it, backdrop);
  setReviewed(it.id, true);
  const done = load(DONEF), old = done[it.id];
  // Det som gällde före det första valet
  done[it.id] = { at: Date.now(), was: old?.was || was, backdrop: !!backdrop || !!old?.backdrop }; save(DONEF, done);
  const later = load(LATERF); if (later[it.id]) { delete later[it.id]; save(LATERF, later); }
  if (thumb) thumbs.changed(it.id);
}
async function undoTitle(it) {
  const d = load(DONEF)[it.id];
  if (d?.backdrop && busy.has(it.id)) throw new Error('titeln uppdateras redan');
  await thumbs.undo(it.id);
  await logos.undo(it.id);
  rewritten(it.id);
  if (d?.backdrop) {
    const ovr = load(OVRF); delete ovr[it.name]; delete ovr[it.tmdb]; if (d.was.override) ovr[it.name] = d.was.override; save(OVRF, ovr);
    startJob(it, () => d.was.paths ? writePaths(it, d.was.paths) : fullApply(it));
  }
  setReviewed(it.id, !!d?.was.reviewed);
  // Läses om: en annan titel kan ha sparats medan bilderna lades tillbaka
  if (d) { const now = load(DONEF); delete now[it.id]; save(DONEF, now); }
}

// ---------- Förhandsvisningen: bilden, masken och bakgrunden som appen ritar dem ----------
const previews = new Map();                                // backdrops som provas utan att ligga i Jellyfin
const drawn = (m, image, layer) => ({ image, filled: m.background.layers.some(l => l.name === 'fill'), layers: m.background.layers.map(l => ({ blend: l.blend, src: layer(l) })),
  screen: m.background.screen, picture: m.background.picture, edges: m.background.edges, client: m.background.client });
function previewOf(p) {
  if (!previews.has(p)) {
    const made = (async () => {
      const r = await fetch(MATCHER + '/mask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: tmdbImg(p, 'w1280'), widths: [1280] }), signal: AbortSignal.timeout(120000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('media-image-matcher: ' + (j.error || r.status));
      return j.unsupported ? { status: 'unsupported' } : { mirror: !!j.decision?.mirror, ...drawn(j, 'data:image/webp;base64,' + Object.values(j.images)[0], l => 'data:image/webp;base64,' + l.image) };
    })();
    previews.set(p, made); made.catch(() => previews.delete(p));
    if (previews.size > 12) previews.delete(previews.keys().next().value);
  }
  return previews.get(p);
}
/** Speglas en backdrop om thumben är vår? En titel med egen thumb speglas annars inte, så maskerna vet det inte alltid */
const mirrors = new Map();
async function mirrorOf(item, n, image) {
  if (!item.imageTags?.Thumb && masks) { const known = await masks.mirrored(item, item.backdropTags[n]).catch(() => null); if (known !== null) return known; }
  const key = item.id + item.backdropTags[n];
  if (!mirrors.has(key)) {
    const r = await fetch(MATCHER + '/mask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, widths: [1280] }), signal: AbortSignal.timeout(120000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('media-image-matcher: ' + (j.error || r.status));
    mirrors.set(key, !!j.decision?.mirror);
    if (mirrors.size > 500) mirrors.delete(mirrors.keys().next().value);
  }
  return mirrors.get(key);
}
/** De enfärgade logotyperna som de blir om den kandidaten väljs, null om det inte går att göra några */
const tones = new Map();
function tonesOf(id, logo, tag = '') {
  const key = id + logo + tag;
  if (!tones.has(key)) {
    const made = bakes.tryOut(id, logo);
    tones.set(key, made); made.catch(() => tones.delete(key));
    if (tones.size > 40) tones.delete(tones.keys().next().value);
  }
  return tones.get(key);
}
async function ownLogo(id, tag) {
  const r = await media.fetchImage(id, 'Logo', 0, { tag });
  if (!r.ok) throw new Error(`Jellyfin ${r.status} (Logo)`);
  return Buffer.from(await r.arrayBuffer());
}
/** Färdiga thumbs, bäst först: titelns namn på rätt språk (som logotyperna), sedan flest röster. TMDB har dem bland backdrops med text */
const FANART_THUMBS = ['moviethumb', 'tvthumb'];
async function foundThumbs(item) {
  const kind = item.kind === 'series' ? 'tv' : 'movie', { tmdb, tvdb } = item.providerIds;
  const [d, fanart] = await Promise.all([tmdb ? tmdbImages(kind, tmdb, 'null,en,sv').catch(() => null) : null, (kind === 'tv' ? fanartTv(tvdb) : fanartMovie(tmdb)).catch(() => null)]);
  const texted = (d?.backdrops || []).filter(b => b.iso_639_1 && !(b.width < 1000)).sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0)).slice(0, 40);
  const bare = await Promise.race([guessTextless(texted.map(b => b.file_path)), sleep(15000).then(() => new Set())]).catch(() => new Set());
  const order = [...new Set([logos.wanted(item.id), 'en', 'sv'])];
  return [
    ...texted.filter(b => !bare.has(b.file_path)).map(b => ({ url: tmdbImg(b.file_path, 'w1280'), thumb: tmdbImg(b.file_path, 'w500'), provider: 'TMDB', lang: b.iso_639_1, votes: b.vote_count || 0, w: b.width || 0 })),
    ...FANART_THUMBS.flatMap(k => fanart?.[k] || []).filter(f => /^https:/.test(f.url)).map(f => ({ url: f.url, thumb: f.url.replace('/fanart/', '/preview/'), provider: 'Fanart', lang: f.lang, votes: parseInt(f.likes) || 0, w: 1000 })),
  ].filter(f => order.includes(f.lang)).sort((a, b) => order.indexOf(a.lang) - order.indexOf(b.lang) || b.votes - a.votes || b.w - a.w).slice(0, 20).map(({ votes, w, ...f }) => f);
}
/** Thumben som den blir med en viss logotyp (kandidatens url, eller 'current' för den i Jellyfin) och backdrop (sökväg, eller null för den som är först) */
const drafts = new Map();
async function thumbDraft(id, logo, backdrop) {
  const item = await media.getItem(id), other = item && thumbs.options(item).other, n = other && !backdrop && item.backdropTags.length > 1 ? 1 : 0;
  // Med "Hellre en annan" blir den som är först nu titelns andra när en ny väljs
  if (other && item.backdropTags.length) backdrop = null;
  if (!item || (!backdrop && !item.backdropTags.length)) return null;
  const own = logo === 'current' ? item.imageTags?.Logo : '';
  if (logo === 'current' && !own) return null;
  const key = [id, logo, own, backdrop || item.backdropTags[n], !!item.imageTags?.Thumb].join('|');
  if (!drafts.has(key)) {
    const made = (async () => {
      const light = (await tonesOf(id, logo, own))?.dark || (own ? await ownLogo(id, own) : await logos.crop(logo));          // media-image-matcher vänder den själv på ljusa bilder
      if (backdrop) {
        const seen = await previewOf(backdrop);
        return thumbs.draw({ url: tmdbImg(backdrop, 'w1280') }, { image: light.toString('base64') }, !!seen.mirror);
      }
      const r = await media.fetchImage(id, 'Backdrop', n, { tag: item.backdropTags[n] });
      if (!r.ok) throw new Error(`Jellyfin ${r.status} (Backdrop)`);
      const image = Buffer.from(await r.arrayBuffer()).toString('base64');
      return thumbs.draw({ image }, { image: light.toString('base64') }, await mirrorOf(item, n, image));
    })();
    drafts.set(key, made); made.catch(() => drafts.delete(key));
    if (drafts.size > 40) drafts.delete(drafts.keys().next().value);
  }
  return drafts.get(key);
}
const okPath = p => typeof p === 'string' && (/^\/[\w.-]+$/.test(p) || /^https?:\/\/[^\s"'<>]+$/.test(p));
async function variantIn(u) {
  const [fade, shift, placement, layout] = ['fade', 'shift', 'placement', 'layout'].map(k => u.searchParams.get(k));
  if (!layout) return variantOf({ fade, shift, placement });
  // Without a recipe to look in, a layout that has been asked for before still has its background
  const seen = masks.layouts();
  return variantOf({ fade, shift, placement, layout }, (await recipe())?.layouts || { all: seen, own: seen });
}
function sendMask(req, res, u, id, tag, what, variant) {
  const found = masks.file(id, tag, what, parseInt(u.searchParams.get('width') || '0'), variant);
  if (!found) return false;
  // Med rätt version i adressen ändras svaret aldrig
  const fixed = u.searchParams.get('v') === found.version;
  const body = fs.readFileSync(found.file);
  res.writeHead(200, { 'Content-Type': found.type, 'Content-Length': body.length, ETag: `"${found.version}"`,
    'Cache-Control': fixed ? 'private, max-age=31536000, immutable' : 'private, no-cache' });
  res.end(body);
  return true;
}

// ---------- Logotyperna andra tjänster frågar efter: main, dark (för mörk bakgrund) och light (för ljus) ----------
async function logosFor(id) {
  const item = await media.getItem(id);
  if (!item || !['movie', 'series'].includes(item.kind)) return [404, { status: 'unsupported' }];
  const b = logos.lines.has(id) ? await bakes.make(id) : null, tag = item.imageTags.Logo || null;
  const baked = b?.version ? { version: b.version, width: b.width, height: b.height } : null;
  return [200, { itemId: id, main: tag && { version: tag }, dark: baked, light: baked }];
}
async function sendLogo(req, res, u, id, what) {
  let found = null;
  if (what === 'main') {
    const tag = (await media.getItem(id))?.imageTags.Logo, r = tag && await media.fetchImage(id, 'Logo', 0, { tag });
    if (r?.ok) found = { version: tag, type: r.headers.get('content-type') || 'image/png', body: Buffer.from(await r.arrayBuffer()) };
  } else {
    const f = bakes.file(id, what);
    if (f) found = { version: f.version, type: 'image/png', body: fs.readFileSync(f.file) };
  }
  if (!found) return send(res, 404, { status: 'none' });
  // Med rätt version i adressen ändras svaret aldrig
  res.writeHead(200, { 'Content-Type': found.type, 'Content-Length': found.body.length, ETag: `"${found.version}-${what}"`,
    'Cache-Control': u.searchParams.get('v') === found.version ? 'private, max-age=31536000, immutable' : 'private, no-cache' });
  res.end(found.body);
}

// ---------- Återställ val för titlar markerade som klara ----------
// Titlar som markerats klara utan att väljaren har ett sparat val: Jellyfin har de godkända bilderna,
// men state vet inte vilka de är. Jobbet matchar Jellyfins nuvarande backdrops mot kandidaterna
// (TMDB + övriga providers) via matcherns /dupes och sparar träffarna som val. Bilderna i Jellyfin rörs inte.
// POST /api/recover-reviewed (torrkörning) eller ?apply=1 (skriver state); GET /api/recover-reviewed = status.
let recover = { running: false, done: 0, total: 0, apply: false, log: [], matched: [], unmatched: [] };
async function recoverOne(it) {
  const jfb = await backdropsOf(it.id);
  if (!jfb.length) return { status: 'unmatched', why: 'inga backdrops i Jellyfin' };
  const extra = await Promise.race([extraBackdrops(it), sleep(20000).then(() => [])]);
  const d = await tmdbImages(tmdbType(it), it.tmdb, 'null,en,sv').catch(() => ({}));
  const cands = [...(d.backdrops || []), ...extra]
    .map(b => ({ path: b.file_path, lang: b.iso_639_1 ?? null, w: b.width || 0, small: /^https?:/.test(b.file_path) ? (b.thumb || b.file_path) : tmdbImg(b.file_path, 'w300') }))
    .slice(0, 240 - jfb.length);
  if (!cands.length) return { status: 'unmatched', why: 'inga kandidater' };
  const urls = [...jfb.map(b => media.imageUrl(it.id, 'Backdrop', b.index, { tag: b.tag, maxWidth: 500 })), ...cands.map(c => c.small)];
  const r = await fetch(MATCHER + '/dupes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ urls, min: DUP_MIN }), signal: AbortSignal.timeout(600000) });
  if (!r.ok) throw new Error('matcher ' + r.status);
  const groups = (await r.json()).groups || [];
  const n = jfb.length, paths = [];
  for (let k = 0; k < n; k++) {
    const g = groups.find(x => x.includes(k));
    const hits = (g || []).filter(i => i >= n).map(i => cands[i - n])
      .sort((a, b) => ((a.lang === null ? 0 : 1) - (b.lang === null ? 0 : 1)) || (b.w - a.w));
    if (!hits.length) { if (k === 0) return { status: 'unmatched', why: 'backdrop 0 hittades inte bland kandidaterna' }; continue; }
    if (!paths.includes(hits[0].path)) paths.push(hits[0].path);
  }
  return { status: 'matched', paths, of: n };
}
async function runRecover(apply) {
  if (recover.running) return;
  recover = { running: true, done: 0, total: 0, apply, log: [], matched: [], unmatched: [], started: Date.now() };
  try {
    const items = await getItems(true), state = load(STATE), rev = load(REVF), ovr = load(OVRF);
    const todo = items.filter(it => rev[it.id] && !Array.isArray(state[it.id]) && state[it.id] !== 'none' && !overrideFor(it, ovr));
    recover.total = todo.length;
    for (const it of todo) {
      const label = `${it.name}${it.year ? ` (${it.year})` : ''}`;
      try {
        if (!it.tmdb) { recover.unmatched.push({ id: it.id, name: label, why: 'saknar TMDB-id' }); continue; }
        const r = await recoverOne(it);
        if (r.status === 'matched') {
          recover.matched.push({ id: it.id, name: label, paths: r.paths, of: r.of });
          recover.log.push(`✔ ${label}: ${r.paths.length} av ${r.of}`);
          if (apply) setState(it.id, r.paths);
        } else {
          recover.unmatched.push({ id: it.id, name: label, why: r.why });
          recover.log.push(`– ${label}: ${r.why}`);
        }
      } catch (e) { recover.unmatched.push({ id: it.id, name: label, why: e.message }); recover.log.push(`✘ ${label}: ${e.message}`); }
      finally { recover.done++; }
    }
  } catch (e) { recover.log.push('Fel: ' + e.message); }
  recover.running = false; recover.finished = Date.now();
  console.log(`Återställning ${apply ? '' : '(torrkörning) '}klar: ${recover.matched.length} matchade, ${recover.unmatched.length} utan träff`);
}

// ---------- Säsonger ----------
async function seasonsOf(seriesId) {
  return (await media.listItems({ seriesId })).map(x => ({ id: x.id, name: x.name, index: x.index ?? 0,
    backdrops: x.backdropTags.length, tag: x.backdropTags[0] || '', poster: x.imageTags.Primary || '' }))
    .sort((a, b) => a.index - b.index);
}
async function tmdbGet(p) {
  const url = TMDB_API + p + (BEARER ? '' : (p.includes('?') ? '&' : '?') + 'api_key=' + TMDB);
  const r = await fetch(url, { headers: BEARER ? { Authorization: 'Bearer ' + TMDB } : {} });
  if (!r.ok) throw new Error('TMDB ' + r.status);
  return r.json();
}
const FANART = (() => { try { return JSON.parse(fs.readFileSync('/jf/jellyfin.json', 'utf8')).fanart_key || process.env.FANART_KEY || ''; } catch { return process.env.FANART_KEY || ''; } })();
if (!FANART) console.log('Ingen Fanart-nyckel (fanart_key i jellyfin.json eller FANART_KEY) – säsongstaggar från Fanart används inte');
const fanartCache = new Map();
async function fanartGet(what) {             // 'tv/<tvdb>' eller 'movies/<tmdb>'
  if (!FANART) return null;
  const hit = fanartCache.get(what);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.data;
  const r = await fetch(`${process.env.FANART_BASE || 'https://webservice.fanart.tv'}/v3/${what}?api_key=${FANART}`, { signal: AbortSignal.timeout(20000) });
  const data = r.ok ? await r.json() : null;
  if (!r.ok && r.status !== 404) console.error('Fanart', r.status);
  fanartCache.set(what, { at: Date.now(), data });
  return data;
}
const fanartTv = async tvdb => tvdb ? fanartGet('tv/' + tvdb) : null;
const fanartMovie = tmdb => fanartGet('movies/' + tmdb);
async function seasonInfo(seasonId) {
  const se = await media.getItem(seasonId);
  if (!se) throw new Error('säsongen finns inte');
  const sr = await media.getItem(se.seriesId);
  const ids = (sr && sr.providerIds) || {};
  const pt = se.imageTags.Primary;
  return { n: se.index ?? 0, seriesId: se.seriesId, tmdb: ids.tmdb || null, tvdb: ids.tvdb || null,
    poster: pt ? media.imageUrl(seasonId, 'Primary', 0, { maxHeight: 800, tag: pt }) : null };
}
const MATCHER = process.env.MATCHER_URL || 'http://192.168.50.202:3011';
const secs = t0 => ((Date.now() - t0) / 1000).toFixed(1) + ' s';
const _fetch = globalThis.fetch;
globalThis.fetch = (url, o) => {
  if (typeof url !== 'string' || !url.startsWith(MATCHER)) return _fetch(url, o);
  const t0 = Date.now(); let n = '';
  try { const b = JSON.parse(o.body); n = (b.urls || b.candidates || []).length + ' bilder'; } catch {}
  return _fetch(url, o).then(r => (console.log(`[tid]   matcher ${url.slice(MATCHER.length)} ${n}: ${secs(t0)}`), r),
    e => { console.log(`[tid]   matcher ${url.slice(MATCHER.length)} ${n}: fel efter ${secs(t0)} – ${e.message}`); throw e; });
};
const timed = (label, p) => { const t0 = Date.now(); console.log(`[tid] start ${label}`);
  return p.then(v => (console.log(`[tid] KLAR ${label}: ${secs(t0)}`), v), e => { console.log(`[tid] FEL ${label} efter ${secs(t0)}: ${e.message}`); throw e; }); };
const MATCH_MIN = parseInt(process.env.MATCH_MIN || '30');
const smallOf = c => c.thumb || (c.url.includes('/fanart/') ? c.url.replace('/fanart/', '/preview/') : c.url.replace('/t/p/original/', '/t/p/w300/'));
// Ask backdrop-matcher which candidates are cut from the same photo as the season poster
const MATCH_REL = parseFloat(process.env.MATCH_REL || '0.35');   // keep matches scoring at least this share of the best one
const matchUrl = c => /\/t\/p\/[^/]+\//.test(c.url) ? c.url.replace(/\/t\/p\/[^/]+\//, '/t/p/w780/') : c.url;
async function addMatches(info, out) {
  if (!info.poster) return;
  const list = out.filter(c => c.group !== 'still');
  if (!list.length) return;
  try {
    const r = await fetch(MATCHER + '/match', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ poster: info.poster, candidates: list.map(matchUrl) }), signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw new Error('matcher ' + r.status);
    const { scores, zoom = {} } = await r.json();
    const best = Math.max(0, ...list.map(c => scores[matchUrl(c)] || 0));
    const min = Math.max(MATCH_MIN, best * MATCH_REL);
    for (const c of list) { const sc = scores[matchUrl(c)]; if (sc >= min) { c.match = sc; c.zoom = zoom[matchUrl(c)] ?? null; } }
    // Matches first; among them the widest framing (lowest zoom = more of the picture), then score
    out.sort((a, b) => (!!b.match - !!a.match) || ((a.zoom ?? 99) - (b.zoom ?? 99)) || ((b.match || 0) - (a.match || 0)));
    const ms = out.filter(c => c.match);
    if (ms.length > 1 && ms[0].zoom != null) ms[0].widest = true;
  } catch (e) { console.error('matcher', e.message); }
}
// 1) Fanart: this season → all seasons → other seasons   2) Jellyfin's own hits (TMDB etc.)   3) TMDB episode stills
const USEDF = path.join(DIR, 'season-backdrops.json');   // seasonId -> { url } set via the picker
async function markUsed(seasonId, info, out) {
  const used = load(USEDF), byUrl = {};
  for (const se of await seasonsOf(info.seriesId)) {
    if (se.id === seasonId || !se.backdrops) continue;
    const r = used[se.id];
    if (r && r.url) (byUrl[r.url] = byUrl[r.url] || []).push({ id: se.id, name: se.name });
  }
  for (const c of out) if (byUrl[c.url]) c.usedBy = byUrl[c.url];
}
const DUP_MIN = parseInt(process.env.DUP_MIN || '40');    // SIFT matches needed to call two images the same picture
async function dedupe(out) {
  if (out.length < 2) return out;
  let groups;
  try {
    const r = await fetch(MATCHER + '/dupes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: out.map(smallOf), min: DUP_MIN }), signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw new Error('matcher ' + r.status);
    groups = (await r.json()).groups || [];
  } catch (e) { console.error('dedupe', e.message); return out; }
  if (out.length > 250) groups.push(...out.slice(250).map((_, k) => [250 + k]));   // the matcher only looks at the first 250
  const keep = [];
  for (const g of groups) {
    g.sort((x, y) => x - y);                               // out is in priority order: lowest index wins
    const best = { ...out[g[0]] }, rest = g.slice(1).map(i => out[i]);
    if (best.provider === 'TheTVDB' && !best.lang) {
      const all = [out[g[0]], ...rest];
      const reliableFree = all.some(c => !c.lang && c.provider !== 'TheTVDB' && c.group !== 'still');
      const txt = all.find(c => c.lang && c.provider !== 'TheTVDB');
      if (txt && !reliableFree) best.lang = txt.lang;
    }
    if (!rest.length) { keep.push([g[0], best]); continue; }
    best.dups = rest.length;
    if (rest.some(c => c.widest)) best.widest = true;
    for (const c of rest) if (c.match && (!best.match || c.match > best.match)) best.match = c.match;
    const used = [out[g[0]], ...rest].filter(c => c.usedBy);
    if (used.length) {
      if (!best.usedBy) {                                  // show the exact file another season uses, so "Flytta hit" can find it
        const u = used[0];
        Object.assign(best, { url: u.url, thumb: u.thumb, provider: u.provider, lang: u.lang, w: u.w || best.w, h: u.h || best.h });
      }
      best.usedBy = [];
      for (const c of used) for (const x of c.usedBy) if (!best.usedBy.some(y => y.id === x.id)) best.usedBy.push(x);
    }
    keep.push([g[0], best]);
  }
  return keep.sort((x, y) => x[0] - y[0]).map(x => x[1]);
}
// Which of the series' TMDB backdrops belong to a season? { file_path: ['Säsong 5', …] }
const SEASONALF = path.join(DIR, 'seasonal.json');   // cached poster matches per series (7 days)
const seasonalJobs = new Map();
const MATCH_PAR = Math.max(1, parseInt(process.env.MATCH_PAR || '4'));
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}
async function seasonalMatches(it) {
  const out = {};
  const add = (p, n) => { (out[p] = out[p] || []); if (!out[p].includes(n)) out[p].push(n); };
  const d = await tmdbImages('tv', it.tmdb, 'null,en,sv');
  const paths = (d.backdrops || []).map(b => b.file_path), urls = paths.map(p => tmdbImg(p, 'w780'));
  if (!paths.length) return out;
  const seasons = (await seasonsOf(it.id)).filter(x => x.index > 0 && x.poster), hits = [];
  await pool(seasons, MATCH_PAR, async (se, k) => {
    try {
      const r = await fetch(MATCHER + '/match', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ poster: media.imageUrl(se.id, 'Primary', 0, { maxHeight: 800, tag: se.poster }), candidates: urls }),
        signal: AbortSignal.timeout(600000) });
      if (!r.ok) throw new Error('matcher ' + r.status);
      const { scores } = await r.json();
      const best = Math.max(0, ...urls.map(u => scores[u] || 0)), min = Math.max(MATCH_MIN, best * MATCH_REL);
      hits[k] = urls.map((u, i) => (scores[u] || 0) >= min ? paths[i] : null).filter(Boolean);
    } catch (e) { console.error('seasonal', it.name, se.name, e.message); }
  });
  seasons.forEach((se, k) => (hits[k] || []).forEach(p => add(p, se.name)));
  const all = load(SEASONALF); all[it.id] = { at: Date.now(), map: out }; save(SEASONALF, all);
  return out;
}
async function seasonalFor(it) {
  if (it.type !== 'Series' || !it.tmdb) return {};
  const c = load(SEASONALF)[it.id];
  let map;
  if (c && Date.now() - c.at < 7 * 864e5) map = c.map;
  else {
    if (!seasonalJobs.has(it.id)) seasonalJobs.set(it.id, timed(it.name + ' – säsonger', seasonalMatches(it)).finally(() => seasonalJobs.delete(it.id)));
    map = await seasonalJobs.get(it.id);
  }
  const out = JSON.parse(JSON.stringify(map || {}));
  // plus whatever the seasons currently use (picked in the picker), always fresh
  const used = load(USEDF);
  for (const se of await seasonsOf(it.id)) {
    const r = used[se.id], m = r && r.url && r.url.match(/^https:\/\/image\.tmdb\.org\/t\/p\/[^/]+(\/[^/]+)$/);
    if (m) { (out[m[1]] = out[m[1]] || []); if (!out[m[1]].includes(se.name)) out[m[1]].push(se.name); }
  }
  return out;
}

// Duplicate groups for a list of TMDB paths: { path: groupNo } (paths in the same group show the same picture)
const dupCache = new Map();
const POP_BONUS = parseFloat(process.env.POP_BONUS || '2');
const SEASON_PEN = parseFloat(process.env.SEASON_PEN || '4');            // season key art: small minus, not a hard rule
const RES_BONUS = w => w >= 3840 ? 6 : w >= 2560 ? 4 : 0;               // sharper originals score more   // extra points per copy of the same picture
async function singleSeason(it) { return it.type === 'Series' && (await seasonsOf(it.id)).filter(x => x.index > 0).length === 1; }
const tierB = b => b.episode ? 2 : (b.used || (b.seasons && !b.keyart && !b.oneSeason)) ? 1 : 0;
const valB = b => (b.pop ?? b.votes ?? 0) + RES_BONUS(b.maxW ?? b.w ?? 0) + (b.lang === null ? PEOPLE_BONUS(b.people) : 0) + (b.keyart ? KEYART_BONUS : 0);
const PEOPLE_BONUS = big => big == null ? 0 : big >= 2 ? 4 : big === 1 ? 3 : -3;
const peopleCache = new Map();
async function peopleOf(paths, waitMs = 0) {        // { path: number of large people }
  const key = paths.join('|');
  if (!peopleCache.has(key)) peopleCache.set(key, (async () => {
    const urls = paths.map(p => tmdbImg(p, 'w780'));
    const r = await fetch(MATCHER + '/people', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls }), signal: AbortSignal.timeout(900000) });
    if (!r.ok) throw new Error('matcher ' + r.status);
    const j = (await r.json()).people || {}, out = {};
    paths.forEach((p, i) => { const v = j[urls[i]]; if (v) out[p] = v[0]; });
    return out;
  })().catch(e => { peopleCache.delete(key); console.error('people', e.message); return null; }));
  const job = peopleCache.get(key);
  return waitMs ? Promise.race([job, sleep(waitMs).then(() => null)]) : job;
}
function mergeDups(list, g, ov, cur) {
  if (!g) return list;
  const allVotes = {};                                // votes of every copy of a picture, textless and texted
  list.forEach(b => { const k = g[b.path] ?? b.path; allVotes[k] = (allVotes[k] || 0) + (b.votes || 0); });
  const kaGrp = new Set(list.filter(b => b.keyart).map(b => g[b.path] ?? b.path));
  const spGrp = {};
  list.forEach(b => { if (b.seasons) { const k = g[b.path] ?? b.path; spGrp[k] = [...new Set([...(spGrp[k] || []), ...b.seasons])]; } });
  const byGroup = new Map();
  const txtLang = {};
  list.forEach(b => { if (b.lang !== null && b.provider !== 'TheTVDB') txtLang[g[b.path] ?? b.path] = b.lang; });
  const reliableFree = new Set(list.filter(b => b.lang === null && b.provider !== 'TheTVDB').map(b => g[b.path] ?? b.path));
  list.forEach(b => { const k = g[b.path] ?? b.path; if (b.provider === 'TheTVDB' && b.lang === null && txtLang[k] && !reliableFree.has(k)) b.lang = txtLang[k]; });
  list.forEach((b, i) => { const k = (g[b.path] ?? b.path) + (b.lang === null ? '|t' : '|x'); if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push(i); });
  const out = [];
  for (const idx of byGroup.values()) {
    const keep = idx.find(i => list[i].path === ov) ?? idx.find(i => cur.includes(list[i].path)) ?? idx.reduce((m, i) => (list[i].w || 0) > (list[m].w || 0) ? i : m, idx[0]);
    const b = { ...list[keep], dups: idx.length - 1 };
    if (!b.seasons) for (const i of idx) if (list[i].seasons) { b.seasons = list[i].seasons; break; }
    for (const i of idx) { if (list[i].episode && !b.episode) b.episode = list[i].episode; if (list[i].used) b.used = true; if (list[i].keyart) b.keyart = true; if (list[i].people != null) b.people = Math.max(b.people ?? -1, list[i].people); b.light ??= list[i].light; }
    b.maxW = Math.max(...idx.map(i => list[i].w || 0));
    b.groupVotes = idx.reduce((n, i) => n + (list[i].votes || 0), 0);
    const ownVotes = b.groupVotes;
    if (b.lang === null) b.groupVotes = allVotes[g[b.path] ?? b.path] ?? b.groupVotes;
    b.textVotes = b.groupVotes - ownVotes;
    if (kaGrp.has(g[b.path] ?? b.path)) b.keyart = true;
    if (!b.seasons && spGrp[g[b.path] ?? b.path]) b.seasons = spGrp[g[b.path] ?? b.path];
    b.pop = b.groupVotes + POP_BONUS * b.dups;
    out.push([idx[0], b]);
  }
  const anyFree = out.some(([, b]) => b.lang === null && !b.seasons);
  return out.sort(([xi, x], [yi, y]) => ((x.lang === null ? 0 : 1) - (y.lang === null ? 0 : 1))
    || (tierB(x) - tierB(y)) || (light.last(x.light) - light.last(y.light)) || (valB(y) - valB(x)) || ((y.maxW ?? y.w ?? 0) - (x.maxW ?? x.w ?? 0)) || (xi - yi)).map(x => x[1]);
}
async function dupGroupsOf(paths, waitMs = 0) {
  const key = paths.join('|');
  if (!dupCache.has(key)) dupCache.set(key, (async () => {
    const r = await fetch(MATCHER + '/dupes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: paths.map(p => tmdbImg(p, 'w300')), min: DUP_MIN }), signal: AbortSignal.timeout(600000) });
    if (!r.ok) throw new Error('matcher ' + r.status);
    const g = {}; ((await r.json()).groups || []).forEach((grp, n) => grp.forEach(i => { g[paths[i]] = n; }));
    paths.forEach((p, i) => { if (g[p] === undefined) g[p] = 'x' + i; });
    return g;
  })().catch(e => { dupCache.delete(key); console.error('dupes', e.message); return null; }));
  const job = dupCache.get(key);
  return waitMs ? Promise.race([job, sleep(waitMs).then(() => null)]) : job;
}

// TMDB backdrops that a season of this series currently uses (set via the picker)
async function usedPathsFor(it) {
  const used = load(USEDF), out = new Set();
  for (const se of await seasonsOf(it.id)) {
    const r = used[se.id], m = r && r.url && r.url.match(/^https:\/\/image\.tmdb\.org\/t\/p\/[^/]+(\/[^/]+)$/);
    if (m) out.add(m[1]);
  }
  return out;
}
// Backdrops that are really episode stills: { file_path: 'Avsnitt S2E5' } (cached 30 days)
const EPISODICF = path.join(DIR, 'episodic.json');
const episodeJobs = new Map();
async function episodeMatches(it) {
  const out = {};
  const d = await tmdbImages('tv', it.tmdb, 'null,en,sv');
  const paths = (d.backdrops || []).map(b => b.file_path).slice(0, 150);
  const stills = [];
  for (const se of (await seasonsOf(it.id)).filter(x => x.index > 0)) {
    try {
      const sd = await tmdbGet(`/3/tv/${it.tmdb}/season/${se.index}`);
      for (const e of sd.episodes || []) if (e.still_path) stills.push({ p: e.still_path, label: `Avsnitt S${se.index}E${e.episode_number}` });
    } catch (e) { console.error('episodes', it.name, se.index, e.message); }
  }
  for (const x of stills) if (paths.includes(x.p)) out[x.p] = x.label;           // identical file
  const st = stills.slice(0, Math.max(0, 250 - paths.length));
  if (paths.length && st.length) {
    try {
      const urls = [...paths.map(p => tmdbImg(p, 'w300')), ...st.map(x => tmdbImg(x.p, 'w300'))];
      const r = await fetch(MATCHER + '/dupes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls, min: DUP_MIN }), signal: AbortSignal.timeout(900000) });
      if (!r.ok) throw new Error('matcher ' + r.status);
      for (const grp of (await r.json()).groups || []) {
        const still = grp.find(i => i >= paths.length);
        if (still === undefined) continue;
        for (const i of grp) if (i < paths.length && !out[paths[i]]) out[paths[i]] = st[still - paths.length].label;
      }
    } catch (e) { console.error('episodes', it.name, e.message); }
  }
  const all = load(EPISODICF); all[it.id] = { at: Date.now(), map: out }; save(EPISODICF, all);
  return out;
}
async function episodesFor(it) {
  if (it.type !== 'Series' || !it.tmdb) return {};
  const c = load(EPISODICF)[it.id];
  if (c && Date.now() - c.at < 30 * 864e5) return c.map;
  if (!episodeJobs.has(it.id)) episodeJobs.set(it.id, timed(it.name + ' – avsnitt', episodeMatches(it)).finally(() => episodeJobs.delete(it.id)));
  return episodeJobs.get(it.id);
}

// Key art: backdrops matching a series poster (that is not a season poster). { file_path: true } (cached 7 days)
const KEYARTF = path.join(DIR, 'keyart.json');
const KEYART_BONUS = parseFloat(process.env.KEYART_BONUS || '6');
const keyartJobs = new Map();
async function keyartMatches(it) {
  const out = {};
  const d = await tmdbImages('tv', it.tmdb, 'null,en,sv');
  const bps = (d.backdrops || []).map(b => b.file_path).slice(0, 100);
  let sposters = (d.posters || []).slice().sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0)).map(p => p.file_path).slice(0, 40);
  const seasonPosters = [];
  await pool((await seasonsOf(it.id)).filter(x => x.index > 0), MATCH_PAR, async se => {
    try {
      const im = await tmdbGet(`/3/tv/${it.tmdb}/season/${se.index}/images?include_image_language=null,en,sv`);
      for (const p of (im.posters || []).slice(0, 10)) seasonPosters.push(p.file_path);
    } catch (e) { console.error('keyart', it.name, se.index, e.message); }
  });
  if (seasonPosters.length && sposters.length) {
    const all = [...sposters, ...seasonPosters.filter(p => !sposters.includes(p))].slice(0, 250);
    const drop = new Set(sposters.filter(p => seasonPosters.includes(p)));
    try {
      const r = await fetch(MATCHER + '/dupes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: all.map(p => tmdbImg(p, 'w300')), min: DUP_MIN }), signal: AbortSignal.timeout(900000) });
      if (!r.ok) throw new Error('matcher ' + r.status);
      for (const grp of (await r.json()).groups || [])
        if (grp.some(i => i >= sposters.length)) grp.filter(i => i < sposters.length).forEach(i => drop.add(sposters[i]));
    } catch (e) { console.error('keyart dupes', it.name, e.message); }
    sposters = sposters.filter(p => !drop.has(p));
  }
  const urls = bps.map(p => tmdbImg(p, 'w780'));
  await pool(sposters, MATCH_PAR, async sp => {
    try {
      const r = await fetch(MATCHER + '/match', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ poster: tmdbImg(sp, 'w780'), candidates: urls }), signal: AbortSignal.timeout(600000) });
      if (!r.ok) throw new Error('matcher ' + r.status);
      const { scores } = await r.json();
      const best = Math.max(0, ...urls.map(u => scores[u] || 0)), min = Math.max(MATCH_MIN, best * MATCH_REL);
      urls.forEach((u, i) => { if ((scores[u] || 0) >= min) out[bps[i]] = true; });
    } catch (e) { console.error('keyart match', it.name, e.message); }
  });
  const all = load(KEYARTF); all[it.id] = { at: Date.now(), map: out, posters: sposters.length }; save(KEYARTF, all);
  return out;
}
async function keyartFor(it) {
  if (it.type !== 'Series' || !it.tmdb) return {};
  const c = load(KEYARTF)[it.id];
  if (c && Date.now() - c.at < 7 * 864e5) return c.map;
  if (!keyartJobs.has(it.id)) keyartJobs.set(it.id, timed(it.name + ' – nyckelbilder', keyartMatches(it)).finally(() => keyartJobs.delete(it.id)));
  return keyartJobs.get(it.id);
}

async function seasonCandidates(seasonId) {
  const info = await seasonInfo(seasonId), out = [], seen = new Set();
  const add = c => { if (c.url && !seen.has(c.url)) { seen.add(c.url); out.push(c); } };
  try {
    const fa = await fanartTv(info.tvdb);
    const bg = (fa && fa.showbackground) || [];
    const tier = x => String(x.season) === String(info.n) ? 0 : (!x.season || x.season === 'all') ? 1 : 2;
    bg.slice().sort((x, y) => (tier(x) - tier(y)) || ((x.lang && x.lang !== '00' ? 1 : 0) - (y.lang && y.lang !== '00' ? 1 : 0)) || ((+y.likes || 0) - (+x.likes || 0)))
      .forEach(x => add({ url: x.url, thumb: x.url.replace('/fanart/', '/preview/'), provider: 'Fanart',
        lang: x.lang && x.lang !== '00' ? x.lang : null, w: 1920, h: 1080, votes: +x.likes || 0,
        group: tier(x) === 0 ? 'season' : 'fanart',
        label: tier(x) === 0 ? `Säsong ${info.n}` : tier(x) === 1 ? 'Alla säsonger' : `Säsong ${x.season}` }));
  } catch (e) { console.error('fanart', e.message); }
  for (const [id, group] of [[seasonId, 'season'], [info.seriesId, 'series']]) {
    try {
      const r = media.remoteImages ? await media.remoteImages(id, 'Backdrop') : [];
      r.map(i => ({ url: i.url, thumb: i.thumb, provider: i.provider, lang: bdLang(i), _rawLang: i.language,
        w: i.width, h: i.height, votes: i.votes, group }))
        .sort((x, y) => ((x.lang ? 1 : 0) - (y.lang ? 1 : 0)) || (y.votes - x.votes) || (y.w - x.w))
        .forEach(add);
    } catch (e) { console.error('remote images', e.message); }
  }
  await fixTvdbLang(out, 'url', 'lang');
  if (info.tmdb) {
    try {
      const d = await tmdbGet(`/3/tv/${info.tmdb}/season/${info.n}`);
      for (const e of d.episodes || []) if (e.still_path)
        add({ url: tmdbImg(e.still_path, 'original'), thumb: tmdbImg(e.still_path, 'w300'), provider: 'TMDB',
          label: 'Avsnitt ' + e.episode_number, lang: null, w: 0, h: 0, votes: 0, group: 'still' });
    } catch (e) { console.error('tmdb season', e.message); }
  }
  await addMatches(info, out);
  await markUsed(seasonId, info, out);
  return await dedupe(out);
}
// Season posters: Fanart season posters for this season first, then Jellyfin's hits (TMDB), Swedish/English first
async function posterCandidates(seasonId) {
  const info = await seasonInfo(seasonId), out = [], seen = new Set();
  const add = c => { if (c.url && !seen.has(c.url)) { seen.add(c.url); out.push(c); } };
  const lr = l => l === 'sv' ? 0 : l === 'en' ? 1 : !l ? 2 : 3;
  try {
    const fa = await fanartTv(info.tvdb);
    ((fa && fa.seasonposter) || []).filter(x => String(x.season) === String(info.n))
      .map(x => ({ url: x.url, thumb: x.url.replace('/fanart/', '/preview/'), provider: 'Fanart', lang: x.lang && x.lang !== '00' ? x.lang : null, votes: +x.likes || 0, group: 'fanart' }))
      .sort((a, b) => (lr(a.lang) - lr(b.lang)) || (b.votes - a.votes)).forEach(add);
  } catch (e) { console.error('fanart posters', e.message); }
  try {
    const r = media.remoteImages ? await media.remoteImages(seasonId, 'Primary') : [];
    r.map(i => ({ url: i.url, thumb: i.thumb, provider: i.provider, lang: i.language,
      w: i.width, h: i.height, votes: i.votes, group: i.provider === 'Fanart' ? 'fanart' : 'other' }))
      .sort((a, b) => (lr(a.lang) - lr(b.lang)) || (b.votes - a.votes) || (b.w - a.w)).forEach(add);
  } catch (e) { console.error('season posters', e.message); }
  return out;
}
// Style sets: for every season's poster candidates, how well does the style recur in the other seasons?
const posterSetCache = new Map();
async function posterSet(seriesId, fresh) {
  const hit = posterSetCache.get(seriesId);
  if (!fresh && hit && Date.now() - hit.at < 30 * 60e3) return hit.data;
  const per = {};
  for (const se of (await seasonsOf(seriesId)).filter(x => x.index > 0)) per[se.id] = { season: se.index, list: await posterCandidates(se.id) };
  const groups = {};
  for (const v of Object.values(per)) groups[v.season] = v.list.map(smallOf);
  let res = { set: {}, nn: {} };
  if (Object.keys(groups).length > 1) {
    try {
      const r = await fetch(MATCHER + '/style', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups }), signal: AbortSignal.timeout(180000) });
      if (r.ok) res = await r.json(); else console.error('style', r.status);
    } catch (e) { console.error('style', e.message); }
  }
  for (const v of Object.values(per)) for (const c of v.list) c.set = res.set[smallOf(c)] ?? null;
  const data = { per, nn: res.nn || {} };
  posterSetCache.set(seriesId, { at: Date.now(), data });
  return data;
}
async function seasonPosters(seasonId) {
  const info = await seasonInfo(seasonId);
  const d = await posterSet(info.seriesId);
  const list = (d.per[seasonId] || { list: await posterCandidates(seasonId) }).list.slice();
  return list.map((c, i) => ({ ...c, _i: i })).sort((a, b) => ((b.set ?? -1) - (a.set ?? -1)) || (a._i - b._i))
    .map(({ _i, ...c }) => ({ ...c, seasons: Object.keys(d.per).length }));
}
// Use one poster's style for the whole series: the chosen poster here, the closest-looking poster in every other season
async function applyPosterStyle(seriesId, url) {
  const d = await posterSet(seriesId);
  let origin = null;
  for (const [sid, v] of Object.entries(d.per)) if (v.list.some(c => c.url === url)) origin = sid;
  if (!origin) throw new Error('affischen hittades inte bland kandidaterna');
  const full = {};
  for (const v of Object.values(d.per)) for (const c of v.list) full[smallOf(c)] = c.url;
  const nn = d.nn[smallOf(d.per[origin].list.find(c => c.url === url))] || {};
  await setSeasonPoster(origin, url);
  let applied = 1;
  for (const [sid, v] of Object.entries(d.per)) {
    if (sid === origin) continue;
    const best = nn[String(v.season)];
    if (!best || !full[best[0]]) continue;
    await setSeasonPoster(sid, full[best[0]]); applied++;
    await sleep(150);
  }
  return { applied };
}
async function setSeasonPoster(seasonId, url) {
  await media.addImageFromUrl(seasonId, 'Primary', url);
}
async function setSeasonBackdrop(seasonId, url) {
  const old = await backdropsOf(seasonId);
  for (let i = old.length - 1; i >= 0; i--) await delBackdrop(seasonId, old[i].index);
  await media.addImageFromUrl(seasonId, 'Backdrop', url);
  const used = load(USEDF); used[seasonId] = { url, at: Date.now() }; save(USEDF, used);
  masks?.changed(seasonId);
}
async function clearSeasons(seriesId) {
  let cleared = 0;
  for (const se of await seasonsOf(seriesId)) {
    if (!se.backdrops) continue;
    const old = await backdropsOf(se.id);
    for (let i = old.length - 1; i >= 0; i--) await delBackdrop(se.id, old[i].index);
    { const u = load(USEDF); delete u[se.id]; save(USEDF, u); }
    cleared++;
  }
  return { cleared };
}
async function sameAsSeries(seriesId, cands, extra = []) {
  const same = new Set();
  const st = load(STATE)[seriesId], first = Array.isArray(st) && st[0];
  if (first) cands.forEach(c => { if (c.url && c.url.endsWith(first)) same.add(c.url); });
  if (!cands.length) return same;
  try {
    const refs = [media.imageUrl(seriesId, 'Backdrop', 0, { maxWidth: 500 }), ...extra], urls = [...refs, ...cands.slice(0, 250 - refs.length).map(smallOf)];
    const r = await fetch(MATCHER + '/dupes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls, min: DUP_MIN }), signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw new Error('matcher ' + r.status);
    for (const g of (await r.json()).groups || []) if (g.some(i => i < refs.length)) g.filter(i => i >= refs.length).forEach(i => same.add(cands[i - refs.length].url));
  } catch (e) { console.error('sameAsSeries', e.message); }
  return same;
}
async function fillSeasons(seriesId) {
  let filled = 0, none = 0, i = 0; const taken = new Set(), fallbackUsed = [];
  for (const se of await seasonsOf(seriesId)) {
    if (se.backdrops) continue;
    if (se.index > 0 && (await singleSeason({ id: seriesId, type: 'Series' }))) continue;
    const c = (await seasonCandidates(se.id)).filter(x => !x.usedBy && !taken.has(x.url));
    // A backdrop tagged for exactly this season; otherwise a different textless image per season (Fanart first)
    const same = await sameAsSeries(seriesId, c, fallbackUsed);
    let generic = c.filter(x => (x.group === 'fanart' && x.label === 'Alla säsonger' || x.group === 'series') && !x.lang && !same.has(x.url));
    const li = await light.of(generic.map(smallOf)), liked = generic.filter(x => !light.last(li[smallOf(x)]));
    if (liked.length) generic = liked;
    const bestMatch = c.filter(x => x.match).sort((a, b) => ((a.lang ? 1 : 0) - (b.lang ? 1 : 0)) || (b.match - a.match))[0];
    const strong = bestMatch || c.find(x => x.group === 'season' && !x.lang) || c.find(x => x.group === 'season');
    const special = !/^(season|säsong|series|serie|staffel|saison|temporada|sæson|sesong)\s*\d+$/i.test(String(se.name || '').trim());
    const stillPick = special ? c.find(x => x.group === 'still' && !x.lang && !same.has(x.url)) : null;
    const pick = strong || stillPick
      || (generic.length ? generic[(Math.max(se.index, 1) + i) % generic.length] : null)
      || c.find(x => !x.lang && x.group !== 'still' && !same.has(x.url));
    if (!pick) { none++; continue; }
    await setSeasonBackdrop(se.id, pick.url); taken.add(pick.url); if (!strong) fallbackUsed.push(smallOf(pick)); filled++; i++;
    await sleep(150);
  }
  return { filled, none };
}

// ---------- /plugin/* – yta för Jellyfin-pluginen ----------
// Skyddas av delad nyckel i headern X-Picker-Key (env PICKER_KEY). Providervägen läser bara sparat state:
// inga matcher-anrop, så att en stor refresh i Jellyfin inte belastar matchern.
const crypto = require('crypto');
const SEENF = path.join(DIR, 'backdrop-watchdog.json');    // samma "redan kontrollerad"-fil som backdrop-watchdog.js
const PLUGIN_API = 1;
function pluginKeyOk(req) {
  const got = Buffer.from(String(req.headers['x-picker-key'] || '')), want = Buffer.from(PICKER_KEY);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// Titel ur listan om den finns där, annars fråga mediaservern (säsonger, nya titlar)
async function pluginItem(id) {
  const it = (await getItems()).find(i => i.id === id);
  if (it) return { ...it, kind: it.type === 'Series' ? 'series' : 'movie' };
  const x = await media.getItem(id);
  if (!x) return null;
  return { id: x.id, name: x.name, year: x.year, type: x.type, kind: x.kind, tmdb: x.providerIds.tmdb || null, seriesId: x.seriesId, index: x.index };
}
const providerOf = p => !/^https?:/.test(p) || /image\.tmdb\.org/.test(p) ? 'TheMovieDb' : /fanart\.tv/.test(p) ? 'Fanart' : /thetvdb\.com/.test(p) ? 'TheTVDB' : null;

// Väljarens val för en film/serie: sparade val först, sedan resten av den sparade rangordningen.
// Saknas sparat val men titeln har en override (t.ex. nollställd av watchdogen) används overriden.
function titleBackdrops(it, count) {
  const id = it.id;
  let st = load(STATE)[id];
  if (st === 'none') return { source: 'none', images: [] };
  let viaOverride = false;
  if (!Array.isArray(st) || !st.length) {
    const ov = overrideFor(it, load(OVRF));
    if (!ov) return { source: 'unknown', images: [] };
    st = [ov]; viaOverride = true;
  }
  const ranked = (load(RANKEDF)[id] || {}).list || [], size = Object.fromEntries(ranked.map(r => [r.path, r]));
  const paths = [...st];
  for (const r of ranked) if (paths.length < count && !paths.includes(r.path)) paths.push(r.path);
  return {
    source: (viaOverride ? 'override' : 'state') + (paths.length > st.length ? '+ranked' : ''),
    images: paths.slice(0, count).map((p, i) => ({ url: tmdbImg(p, i === 0 ? FIRST_SIZE : EXTRA_SIZE), path: p, rank: i,
      width: (size[p] || {}).w || null, height: (size[p] || {}).h || null, provider: providerOf(p) })),
  };
}
// Säsongsposter som reserv: tomt om TMDB har en säsongsposter (då vinner TMDB), annars TVDB:s säsongsposter, annars seriens poster
const seasonPosterCache = new Map(), seasonPosterAsked = new Set();
async function seasonPosterFallback(id) {
  const hit = seasonPosterCache.get(id);
  if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.r;
  // remoteImages nedan får Jellyfin att fråga alla sina bildkällor, även den här pluginen: samma fråga kommer då
  // tillbaka hit innan den första fått svar, och skulle annars gå runt tills den avbryts
  if (seasonPosterAsked.has(id)) return { source: 'none', images: [] };
  seasonPosterAsked.add(id);
  try { return await findSeasonPoster(id); } finally { seasonPosterAsked.delete(id); }
}
async function findSeasonPoster(id) {
  const info = await seasonInfo(id);
  let r = { source: 'none', images: [] };
  let tmdbHas = false;
  if (info.tmdb) {
    const im = await tmdbGet(`/3/tv/${info.tmdb}/season/${info.n}/images?include_image_language=null,en,sv`).catch(() => null);
    tmdbHas = !!(im && (im.posters || []).length);
  }
  if (tmdbHas) r = { source: 'tmdb-has-poster', images: [] };
  else {
    const tv = (media.remoteImages ? await media.remoteImages(id, 'Primary').catch(() => []) : [])
      .filter(i => i.provider === 'TheTVDB').sort((a, b) => (b.votes - a.votes) || (b.width - a.width));
    if (tv.length) r = { source: 'tvdb-season', images: [{ url: tv[0].url, rank: 0, width: tv[0].width || null, height: tv[0].height || null, provider: 'TheTVDB' }] };
    else {
      const sr = info.seriesId && await media.getItem(info.seriesId);
      if (sr && sr.imageTags.Primary)
        r = { source: 'series-poster', images: [{ url: media.imageUrl(sr.id, 'Primary', 0, { tag: sr.imageTags.Primary }), rank: 0, width: null, height: null, provider: null }] };
    }
  }
  seasonPosterCache.set(id, { at: Date.now(), r });
  return r;
}
async function pluginImages(id, type, countParam) {
  const it = await pluginItem(id);
  if (!it) return { code: 404, body: { error: 'okänt objekt' } };
  let limit = null, count = parseInt(countParam);
  if (!Number.isFinite(count)) { limit = await media.getBackdropLimit(id); count = limit ?? COUNT; }
  count = Math.max(0, Math.min(count, 100));
  let r;
  if (type === 'Backdrop' && (it.kind === 'movie' || it.kind === 'series')) r = titleBackdrops(it, count);
  else if (type === 'Backdrop' && it.kind === 'season') {
    const used = load(USEDF)[id];
    r = used && used.url && count > 0 ? { source: 'season', images: [{ url: used.url, rank: 0, width: null, height: null, provider: providerOf(used.url) }] } : { source: 'none', images: [] };
  }
  else if (type === 'Primary' && it.kind === 'season') r = await seasonPosterFallback(id);
  else r = { source: 'unsupported', images: [] };
  return { code: 200, body: { itemId: id, kind: it.kind, type, count, limit, ...r } };
}

// Kontroll efter ItemUpdated: är backdrop 0 fortfarande väljarens val? (som backdrop-watchdog.js, för en titel)
const checkJobs = new Map(), checkResults = {};
async function checkItem(id, dry) {
  const st = load(STATE)[id];
  if (!Array.isArray(st) || !st.length) return { status: 'no-choice' };
  const imgs = await media.getImages(id, 'Backdrop');
  const key = `${imgs[0]?.tag}|${st[0]}`;
  let what = null;
  if (!imgs.length) what = 'missing';
  else {
    const prev = load(SEENF)[id] || '';
    if (prev === key) return { status: 'ok', cached: true };
    // Samma val men en annan bild först, och den bild som låg först finns kvar längre bak: Jellyfin har
    // ändrat ordningen. Det avgörs på taggarna, utan media-image-matcher.
    const prevTag = prev.endsWith('|' + st[0]) ? prev.slice(0, -(st[0].length + 1)) : '';
    if (prevTag && imgs.slice(1).some(x => x.tag === prevTag)) what = 'reordered';
  }
  if (!what) {
    const r = await fetch(MATCHER + '/dupes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: [media.imageUrl(id, 'Backdrop', 0, { tag: imgs[0].tag, maxWidth: 500 }), tmdbImg(st[0], 'w300')], min: DUP_MIN }),
      signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error('matcher ' + r.status);
    const same = ((await r.json()).groups || []).some(g => g.includes(0) && g.includes(1));
    if (same) { const seen = load(SEENF); seen[id] = key; save(SEENF, seen); return { status: 'ok' }; }
    what = 'different';
  }
  const it = await pluginItem(id);
  if (!it || (it.kind !== 'movie' && it.kind !== 'series')) return { status: 'drift', what, action: 'none' };
  if (load(REVF)[id] && !overrideFor(it, load(OVRF))) return { status: 'drift', what, action: 'none (reviewed)' };
  if (dry) return { status: 'drift', what, action: 'none (dry run)' };
  const started = startJob(it, () => fullApply(it));
  return { status: 'drift', what, action: started ? 'reapply' : 'busy' };
}
function startCheck(id, dry) {
  if (!checkJobs.has(id)) checkJobs.set(id, Promise.all([checkItem(id, dry), dry ? null : logos.check(id).catch(e => ({ status: 'error', error: e.message }))])
    .then(([r, logo]) => ({ ...r, ...(logo && logo.status !== 'none' && { logo }) }))
    .then(r => { if (!dry) thumbs.changed(id); return r; })
    .then(r => (checkResults[id] = { ...r, at: Date.now() }))
    .catch(e => (checkResults[id] = { status: 'error', error: e.message, at: Date.now() }))
    .finally(() => checkJobs.delete(id)));
  return checkJobs.get(id);
}

// Ny titel i Jellyfin (pluginen anropar efter ItemAdded + första metadatahämtningen): välj backdrops direkt
// i stället för att vänta på nattkörningen. Samma val som batchkörningen: bara om titeln behöver det
// (har TMDB-id, inget sparat val, inte markerad klar). Nya serier får även säsongerna fyllda.
// En ny säsong i en befintlig serie fyller seriens säsonger som saknar backdrop.
async function fillSeasonsJob(seriesId) {
  const key = 'seasons:' + seriesId;
  if (busy.has(key)) return { filled: 0, busy: true };
  busy.add(key);
  try { return await fillSeasons(seriesId); } finally { busy.delete(key); }
}
// Ny titel: masker till dess backdrops, och till säsongernas om det är en serie. Det som redan är klart görs inte om.
async function maskAll(it) {
  if (!masks) return;
  masks.changed(it.id);
  if (it.type !== 'Series') return;
  try { for (const s of await seasonsOf(it.id)) if (s.backdrops) masks.changed(s.id); }
  catch (e) { console.error(it.name, 'säsongernas masker', e.message); }
}
async function newItem(id) {
  const x = await media.getItem(id);
  if (!x) return { status: 'unknown-item' };
  itemsAt = 0;                                        // listan i UI:t ska se den nya titeln
  if (x.kind === 'season') {
    if (!x.seriesId || process.env.SEASONS === '0') { masks?.changed(x.id); return { status: 'skipped' }; }
    const started = startJob({ id: 'season-new:' + x.seriesId, name: x.name }, async () => {
      try { return { status: 'ok', ...await fillSeasonsJob(x.seriesId) }; } finally { masks?.changed(x.id); }
    });
    if (!started) masks?.changed(x.id);
    return { status: started ? 'started' : 'busy', kind: 'season' };
  }
  if (x.kind !== 'movie' && x.kind !== 'series') return { status: 'unsupported' };
  const it = { id: x.id, name: x.name, year: x.year, type: x.type, tmdb: x.providerIds.tmdb || null };
  // Masken görs också när väljaren inget väljer: då är det Jellyfins egen backdrop som visas
  if (!it.tmdb) { masks?.changed(it.id); return { status: 'noid', kind: x.kind }; }
  if (!needsWork(it, load(STATE), load(OVRF))) { await maskAll(it); return { status: 'has-choice', kind: x.kind }; }
  logos.again(it.id).catch(e => console.error(it.name, 'logotyper', e.message));      // till Förslag
  const started = startJob(it, async () => {
    try {
      const r = await fullApply(it);
      console.log(`Ny titel: ${it.name} → ${r.status}`);
      if (it.type === 'Series' && process.env.SEASONS !== '0') {
        try { r.seasons = await fillSeasonsJob(it.id); } catch (e) { console.error(it.name, 'säsonger', e.message); }
      }
      return r;
    } finally { await maskAll(it); }
  });
  return { status: started ? 'started' : 'busy', kind: x.kind };
}

async function handlePlugin(req, res, u, p) {
  if (!PICKER_KEY) return send(res, 503, { error: 'PICKER_KEY är inte satt' });
  if (!pluginKeyOk(req)) return send(res, 401, { error: 'fel nyckel' });

  if (p === '/plugin/health' && req.method === 'GET') {
    const server = media.ping ? await media.ping().catch(e => ({ ok: false, error: e.message })) : { ok: null };
    const matcher = await _fetch(MATCHER + '/', { signal: AbortSignal.timeout(2000) }).then(() => ({ ok: true }), e => ({ ok: false, error: e.message }));
    const st = load(STATE);
    return send(res, 200, { ok: true, api: PLUGIN_API, server, matcher, titles: Object.values(st).filter(Array.isArray).length, job: { running: job.running }, masks: masks?.status() || null });
  }
  let m = p.match(/^\/plugin\/(backdrops|images)\/([0-9a-f]+)$/);
  if (m && req.method === 'GET') {
    const type = m[1] === 'backdrops' ? 'Backdrop' : (u.searchParams.get('type') || 'Backdrop');
    const r = await pluginImages(m[2], type, u.searchParams.get('count'));
    return send(res, r.code, r.body);
  }
  if (p === '/plugin/recipe' && req.method === 'GET') {
    if (!masks) return send(res, 404, { status: 'off' });
    const r = await recipe();
    if (!r) return send(res, 503, { status: 'matcher-down' });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', ETag: `"recipe-${r.version}-${r.hash}"` });
    return res.end(r.body);
  }
  if (p === '/plugin/masks' && req.method === 'GET') return masks ? send(res, 200, masks.list()) : send(res, 404, { status: 'off' });
  m = p.match(/^\/plugin\/mask\/([0-9a-f]+)(?:\/([a-z]{1,20}))?$/);
  if (m && req.method === 'GET') {
    const tag = u.searchParams.get('tag') || '';
    if (!masks) return send(res, 404, { status: 'off' });
    if (!/^[\w-]+$/.test(tag)) return send(res, 400, { error: 'tag saknas' });
    const variant = await variantIn(u);
    if (variant.error) return send(res, 400, { status: 'bad-request', error: variant.error });
    if (m[2] && sendMask(req, res, u, m[1], tag, m[2], variant.name)) return;
    const r = await masks.get(m[1], tag, variant.name);
    if (m[2] && !r.status) return send(res, 404, { status: 'none' });       // bakgrundslagret finns inte för den här bilden
    return send(res, r.status ? 404 : 200, r);
  }
  m = p.match(/^\/plugin\/logo\/([0-9a-f]+)(?:\/(main|dark|light))?$/);
  if (m && req.method === 'GET') return m[2] ? sendLogo(req, res, u, m[1], m[2]) : send(res, ...await logosFor(m[1]));
  m = p.match(/^\/plugin\/new\/([0-9a-f]+)$/);
  if (m && req.method === 'POST') return send(res, 200, await newItem(m[1]));
  if (m && req.method === 'GET') return send(res, lastResult[m[1]] ? 200 : 404, lastResult[m[1]] || { error: 'inget resultat ännu' });
  m = p.match(/^\/plugin\/check\/([0-9a-f]+)$/);
  if (m && req.method === 'POST') {
    const chk = startCheck(m[1], u.searchParams.has('dry'));
    if (u.searchParams.has('wait')) return send(res, 200, await chk);
    return send(res, 202, { queued: true });
  }
  if (m && req.method === 'GET') return send(res, checkResults[m[1]] ? 200 : 404, checkResults[m[1]] || { error: 'ingen kontroll ännu' });
  send(res, 404, { error: 'not found' });
}

// The background recipe from media-image-matcher (GET /recipe), for clients that bake the background
// themselves when there is no finished one. Kept for 5 minutes; the last one is used while the matcher is away
async function recipe() {
  if (recipeCache && Date.now() - recipeCache.at < 5 * 60 * 1000) return recipeCache;
  try {
    const r = await fetch(MATCHER + '/recipe', { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = await r.text();
    const parsed = JSON.parse(body);
    recipeCache = { at: Date.now(), body, version: parsed.recipe ?? 0, layouts: layoutsIn(parsed), client: (({ comment, ...rest }) => rest)(parsed.client || {}),
      hash: require('crypto').createHash('sha256').update(body).digest('hex').slice(0, 12) };      // what only clients draw, such as layouts, changes without a new number
  } catch (e) {
    console.log(`[masker] receptet kunde inte hämtas: ${e.message}`);
    if (recipeCache) recipeCache.at = Date.now() - 4 * 60 * 1000;   // försöker igen om en minut
  }
  return recipeCache;
}

// ---------- HTTP ----------
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const readBody = req => new Promise(resolve => {
  let d = ''; req.on('data', c => d += c); req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
});
// Gränssnittet är en enda sida, hopsatt av filerna i ui/: pluginen släpper bara fram själva sidan och api/, img/ och poster/
const UI = path.join(__dirname, 'ui');
const page = () => fs.readFileSync(path.join(UI, 'index.html'), 'utf8')
  .replace(/<!-- (\w+\.(css|js)) -->/g, (_, f, kind) => { const t = fs.readFileSync(path.join(UI, f), 'utf8'); return kind === 'css' ? `<style>\n${t}</style>` : `<script>\n${t}</script>`; });

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    if (p.startsWith('/plugin/')) return await handlePlugin(req, res, u, p);

    if (p === '/' && req.method === 'GET') return send(res, 200, page(), 'text/html; charset=utf-8');

    if (p === '/api/titles' && req.method === 'GET') { if (u.searchParams.has('refresh')) itemsAt = 0; return send(res, 200, { titles: await titles(), scan: scanStatus() }); }
    if (p === '/api/scan' && req.method === 'POST') { runScan(); return send(res, 202, scanStatus()); }
    if (p === '/api/scan' && req.method === 'DELETE') { stopScan(); return send(res, 202, scanStatus()); }
    if (p === '/api/scan' && req.method === 'GET') return send(res, 200, scanStatus());
    if (p === '/api/preview' && req.method === 'POST') {
      const { path: want } = await readBody(req);
      return okPath(want) ? send(res, 200, await previewOf(want)) : send(res, 400, { error: 'ogiltig bild' });
    }
    const t = p.match(/^\/api\/title\/([0-9a-f]+)\/(take|undo|later)$/);
    if (t && req.method === 'POST') {
      const it = (await getItems()).find(i => i.id === t[1]), body = await readBody(req);
      if (!it) return send(res, 404, { error: 'okänt objekt' });
      if (t[2] === 'later') { const later = load(LATERF); if (body.on === false) delete later[it.id]; else later[it.id] = Date.now(); save(LATERF, later); }
      if (t[2] === 'undo') await undoTitle(it);
      if (t[2] === 'take') {
        if (body.backdrop && body.backdrop !== 'auto' && !okPath(body.backdrop)) return send(res, 400, { error: 'ogiltig bild' });
        if (body.thumb !== undefined && !['made', 'kept'].includes(body.thumb) && typeof body.thumb?.url !== 'string') return send(res, 400, { error: 'thumb ska vara made, kept eller { url }' });
        await takeTitle(it, body);
      }
      return send(res, 200, { ok: true });
    }
    const th = req.method === 'GET' && p.match(/^\/api\/title\/([0-9a-f]+)\/thumb(?:\/(kept|made|found))?$/);
    if (th) {
      if (th[2] === 'made') {
        const c = u.searchParams.get('logo') === 'current' ? { url: 'current' } : logos.candidate(th[1], u.searchParams.get('logo') || ''), want = u.searchParams.get('backdrop');
        if (!c || (want && !okPath(want))) return send(res, 400, { error: 'ogiltig bild' });
        const body = await thumbDraft(th[1], c.url, want);
        if (!body) return send(res, 404, { error: 'ingen backdrop' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      const item = await media.getItem(th[1]);
      if (!item) return send(res, 404, { error: 'okänt objekt' });
      await thumbs.settle(item);
      if (!th[2]) return send(res, 200, thumbs.options(item));
      if (th[2] === 'found') return send(res, 200, { found: await foundThumbs(item) });
      const now = await thumbs.kept(item);
      if (!now) return send(res, 404, { error: 'ingen thumb' });
      res.writeHead(200, { 'Content-Type': now.type, 'Cache-Control': 'no-store' });
      return res.end(now.data);
    }
    const tone = req.method === 'GET' && p.match(/^\/api\/logos\/([0-9a-f]+)\/tone\/([0-9a-f]{16}|current)\/(dark|light)$/);
    if (tone) {
      const own = tone[2] === 'current' && (await media.getItem(tone[1]))?.imageTags?.Logo, c = tone[2] === 'current' ? own && { url: 'current' } : logos.candidate(tone[1], tone[2]);
      const body = c && (await tonesOf(tone[1], c.url, own || ''))?.[tone[3]];
      if (!body) return send(res, 404, { error: 'ingen enfärgad logotyp' });
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    const mask = req.method === 'GET' && p.match(/^\/api\/mask\/([0-9a-f]+)(?:\/([a-z]{1,20}))?$/);
    if (mask) {
      const tag = u.searchParams.get('tag') || '';
      if (!masks || !/^[\w-]+$/.test(tag)) return send(res, 200, { status: 'off' });
      if (mask[2]) return sendMask(req, res, u, mask[1], tag, mask[2]) || send(res, 404, { status: 'none' });
      const r = await masks.get(mask[1], tag), src = what => `api/mask/${mask[1]}/${what}?tag=${tag}&v=${r.version}`;
      return send(res, 200, r.status ? r : drawn(r, src('image') + '&width=1920', l => src(l.name)));
    }
    const crop = req.method === 'GET' && p.match(/^\/api\/logos\/([0-9a-f]+)\/crop\/([0-9a-f]{16})$/);
    if (crop) {
      const c = logos.candidate(crop[1], crop[2]);
      if (!c) return send(res, 404, { error: 'okänd logotyp' });
      const body = await logos.crop(c.url);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': body.length, 'Cache-Control': 'private, max-age=86400' });
      return res.end(body);
    }

    if (p === '/api/items' && req.method === 'GET') {
      const items = await getItems(u.searchParams.has('refresh'));
      const state = load(STATE), ovr = load(OVRF), rev = load(REVF);
      return send(res, 200, items.map(it => ({
        ...it,
        override: !!overrideFor(it, ovr),
        reviewed: !!rev[it.id],
        busy: busy.has(it.id),
        status: !it.tmdb ? 'noid' : state[it.id] === 'none' ? 'none' : needsWork(it, state, ovr, rev) ? 'pending' : 'done',
      })));
    }

    if (p === '/api/status') return send(res, 200, { ...job, warm });
    if (p === '/api/warm' && req.method === 'POST') { runWarm(); return send(res, 202, { started: true }); }
    if (p === '/api/run' && req.method === 'POST') { runBatch(); return send(res, 202, { started: true }); }
    if (p === '/api/masks/run' && req.method === 'POST') { masksThenThumbs(); return send(res, 202, { started: !!masks }); }
    if (p === '/api/masks/stop' && req.method === 'POST') { masks?.stop(); return send(res, 202, { stopped: !!masks }); }
    if (p === '/api/masks' && req.method === 'GET') return send(res, 200, masks?.status() || {});
    if (p === '/api/thumbs' && req.method === 'GET') return send(res, 200, thumbs.status());
    if (p === '/api/thumbs/settings' && req.method === 'POST') return send(res, 200, thumbs.change(await readBody(req)));
    if (p === '/api/backdrops/settings' && req.method === 'GET') return send(res, 200, light.settings());
    if (p === '/api/backdrops/settings' && req.method === 'POST') return send(res, 200, await light.change(await readBody(req)));
    if (p === '/api/logos' && req.method === 'GET') return send(res, 200, logos.list());
    if (p === '/api/logos/run' && req.method === 'POST') { logos.run(); return send(res, 202, { started: true }); }
    if (p === '/api/logos/stop' && req.method === 'POST') { logos.stop(); return send(res, 202, { stopped: true }); }
    if (p === '/api/logos/settings' && req.method === 'POST') return send(res, 200, logos.change(await readBody(req)));
    const logo = p.match(/^\/api\/logos\/([0-9a-f]+)$/);
    if (logo && ['GET', 'POST'].includes(req.method)) {                  // POST = sök igen
      const found = req.method === 'POST' ? await logos.again(logo[1]) : logos.detail(logo[1]);
      return found ? send(res, 200, found) : send(res, 404, { error: 'inte sökt än' });
    }
    if (p === '/api/samples' && req.method === 'GET')
      return send(res, 200, await require('./samples').samples(media, (u.searchParams.get('groups') || '').split(','), parseInt(u.searchParams.get('count') || '0')));
    const sample = req.method === 'GET' && p.match(/^\/api\/samples\/([0-9a-f]+)\/(Backdrop|Primary|Thumb|Logo)$/);
    if (sample) {
      const small = u.searchParams.get('w') === String(SMALL);
      const r = await media.fetchImage(sample[1], sample[2], 0, { tag: (u.searchParams.get('tag') || '').replace(/[^\w-]/g, ''), ...(small && { maxWidth: SMALL, quality: 80 }) });
      if (!r.ok) return send(res, 404, { error: 'ingen bild' });
      res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (p === '/api/recover-reviewed' && req.method === 'POST') { runRecover(u.searchParams.get('apply') === '1'); return send(res, 202, { started: true }); }
    if (p === '/api/recover-reviewed' && req.method === 'GET') return send(res, 200, recover);

    // Proxad bild ur Jellyfin (funkar även via Tailscale): /img/<id>/<index>
    let m = p.match(/^\/img\/([0-9a-f]+)(?:\/(\d+))?$/);
    if (m) {
      const w = u.searchParams.get('w') === String(SMALL) ? SMALL : BIG;
      const tag = (u.searchParams.get('tag') || '').replace(/[^\w-]/g, '');
      const buf = await getThumb(m[1], parseInt(m[2] || '0'), tag, w);
      if (!buf) return send(res, 404, { error: 'ingen bild' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': tag ? 'public, max-age=31536000, immutable' : 'no-store' });
      return res.end(buf);
    }

    m = p.match(/^\/api\/item\/([0-9a-f]+)(\/override|\/apply|\/busy|\/reviewed)?$/);
    if (m) {
      const items = await getItems();
      const it = items.find(i => i.id === m[1]);
      if (!it) return send(res, 404, { error: 'okänt objekt' });
      const action = m[2];

      if (action === '/busy') return send(res, 200, { busy: busy.has(it.id), last: lastResult[it.id] || null });
      if (action === '/reviewed' && (req.method === 'POST' || req.method === 'DELETE')) {
        const rev = load(REVF);
        if (req.method === 'POST') rev[it.id] = new Date().toISOString(); else delete rev[it.id];
        save(REVF, rev);
        return send(res, 200, { reviewed: req.method === 'POST' });
      }
      if (!it.tmdb) return send(res, 400, { error: 'saknar TMDB-id' });

      if (!action && req.method === 'GET') {
        const [d0, jfb, extra] = await Promise.all([tmdbImages(tmdbType(it), it.tmdb, 'null,en,sv'), backdropsOf(it.id).catch(() => []),
          Promise.race([extraBackdrops(it), sleep(8000).then(() => [])])]);
        const d = withExtras(d0, extra);
        const quick = u.searchParams.has('quick'), WAIT = quick ? 1500 : 20000, pending = [];
        const within = (name, job, fb) => Promise.race([Promise.resolve(job).then(v => ({ v })), sleep(WAIT).then(() => null)])
          .then(r => r ? (r.v ?? fb) : (pending.push(name), fb)).catch(() => fb);
        const isS = it.type === 'Series', bps = d.backdrops || [];
        const one = isS ? await singleSeason(it).catch(() => false) : false;
        const [dg, ep, ppl, ka, usedP, sp, tg, li] = await Promise.all([
          within('dubbletter', dupGroupsOf(bps.map(b => b.file_path)), null),
          isS ? within('avsnitt', episodesFor(it), {}) : {},
          within('personer', peopleOf(bps.filter(b => b.iso_639_1 === null).map(b => b.file_path).slice(0, 80)), {}),
          isS ? within('nyckelbilder', keyartFor(it), {}) : {},
          isS ? usedPathsFor(it).catch(() => new Set()) : new Set(),
          isS ? within('säsonger', seasonalFor(it), {}) : {},
          within('text', guessTextless(bps.filter(b => b.iso_639_1 !== null && !b.provider).map(b => b.file_path).slice(0, 40)), new Set()),
          within('ljusstyrka', lightOf(bps.map(b => b.file_path)), {}),
        ]);
        const count = jfb.length;
        const st = load(STATE)[it.id];
        return send(res, 200, {
          ...it,
          override: overrideFor(it, load(OVRF)),
          reviewed: !!load(REVF)[it.id],
          current: Array.isArray(st) && st.length === count ? st : [],
          jfCount: count,
          jfBackdrops: jfb,
          busy: busy.has(it.id),
          taken: !!load(DONEF)[it.id],
          pending,
          backdrops: (d.backdrops || []).sort((a, b) => ((a.iso_639_1 === null ? 0 : 1) - (b.iso_639_1 === null ? 0 : 1)) || ((sp[a.file_path] ? 1 : 0) - (sp[b.file_path] ? 1 : 0)) || rank(a, b))
            .map(b => ({ path: b.file_path, provider: b.provider || null, thumb: b.thumb || null, lang: tg.has(b.file_path) ? null : b.iso_639_1, textGuess: tg.has(b.file_path) || undefined, oneSeason: one || undefined, votes: b.vote_count, avg: b.vote_average, w: b.width, h: b.height, seasons: sp[b.file_path] || null, episode: ep[b.file_path] || null, used: usedP.has(b.file_path), people: ppl[b.file_path] ?? null, light: li[b.file_path] ?? null, keyart: !!ka[b.file_path] }))
            .reduce((acc, b, i, all) => (i === 0 ? mergeDups(all, dg, overrideFor(it, load(OVRF)), Array.isArray(st) ? st : []) : acc), []),
        });
      }
      if (action === '/override' && req.method === 'POST') {
        const body = await readBody(req);
        if (!okPath(body.path)) return send(res, 400, { error: 'ogiltig bild' });
        if (busy.has(it.id)) return send(res, 409, { error: 'titeln uppdateras redan' });
        chooseBackdrop(it, body.path); setReviewed(it.id, true);
        return send(res, 202, { queued: true });
      }
      if (action === '/override' && req.method === 'DELETE') {
        if (busy.has(it.id)) return send(res, 409, { error: 'titeln uppdateras redan' });
        const ovr = load(OVRF); delete ovr[it.name]; delete ovr[it.tmdb]; save(OVRF, ovr);
        startJob(it, () => fullApply(it));
        return send(res, 202, { queued: true });
      }
      if (action === '/apply' && req.method === 'POST') {
        if (!startJob(it, () => fullApply(it))) return send(res, 409, { error: 'titeln uppdateras redan' });
        return send(res, 202, { queued: true });
      }
    }

    m = p.match(/^\/api\/item\/([0-9a-f]+)\/seasons\/clear$/);
    if (m && req.method === 'POST') return send(res, 200, await clearSeasons(m[1]));
    // Affisch ur Jellyfin (proxad): /poster/<id>?h=300&tag=…
    m = p.match(/^\/poster\/([0-9a-f]+)$/);
    if (m) {
      const hh = Math.min(parseInt(u.searchParams.get('h') || '300') || 300, 1200);
      let r; try { r = await media.fetchImage(m[1], 'Primary', 0, { maxHeight: hh, quality: 85 }); if (!r.ok) throw 0; } catch { return send(res, 404, { error: 'ingen affisch' }); }
      res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': u.searchParams.get('tag') ? 'public, max-age=31536000, immutable' : 'no-store' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    m = p.match(/^\/api\/season\/([0-9a-f]+)\/(posters|poster)$/);
    if (m) {
      if (m[2] === 'posters' && req.method === 'GET') return send(res, 200, await seasonPosters(m[1]));
      if (m[2] === 'poster' && req.method === 'POST') {
        const body = await readBody(req);
        if (!/^https:\/\/[\w.-]+\//.test(body.url || '')) return send(res, 400, { error: 'ogiltig bild-URL' });
        await setSeasonPoster(m[1], body.url);
        return send(res, 200, { ok: true });
      }
    }
    m = p.match(/^\/api\/item\/([0-9a-f]+)\/posterset\/apply$/);
    if (m && req.method === 'POST') {
      const body = await readBody(req);
      return send(res, 200, await applyPosterStyle(m[1], body.url || ''));
    }
    // Säsonger
    m = p.match(/^\/api\/item\/([0-9a-f]+)\/seasons(\/fill)?$/);
    if (m) {
      if (!m[2] && req.method === 'GET') return send(res, 200, await seasonsOf(m[1]));
      if (m[2] && req.method === 'POST') return send(res, 200, await fillSeasons(m[1]));
    }
    m = p.match(/^\/api\/season\/([0-9a-f]+)\/(candidates|backdrop)$/);
    if (m) {
      if (m[2] === 'candidates' && req.method === 'GET') return send(res, 200, await seasonCandidates(m[1]));
      if (m[2] === 'backdrop' && req.method === 'POST') {
        const body = await readBody(req);
        if (!/^https:\/\/[\w.-]+\//.test(body.url || '')) return send(res, 400, { error: 'ogiltig bild-URL' });
        await setSeasonBackdrop(m[1], body.url);
        if (body.move) {
          const used = load(USEDF);
          for (const [sid, r] of Object.entries(used)) {
            if (sid === m[1] || r.url !== body.url) continue;
            const old = await backdropsOf(sid);
            for (let i = old.length - 1; i >= 0; i--) await delBackdrop(sid, old[i].index);
            delete used[sid];
          }
          save(USEDF, used);
        }
        return send(res, 200, { ok: true });
      }
    }

    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
}).listen(PORT, () => {
  // Det som skickas med Push i backdrop-config ska nå klienterna direkt. Tyst när matchern inte svarar: den frågas igen
  if (masks) (async function follow() { await masks.follow().catch(() => {}); setTimeout(follow, 10e3).unref(); })();
  console.log(`Backdrop-väljaren lyssnar på port ${PORT}`);
  if (WARM) setTimeout(runWarm, 5000);
});
