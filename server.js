// Backdrop-väljare för Jellyfin – textlösa backdrops från TMDB + overrides via webb-GUI
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT || '3000');
const JF = process.env.JF_BASE || 'http://192.168.50.202:8096';
const JF_TOKEN = (()=>{ try { return JSON.parse(require("fs").readFileSync("/jf/jellyfin.json","utf8")).api_key; } catch(e) { return process.env.JF_TOKEN; } })();
const USER = process.env.JF_USER;
const TMDB = process.env.TMDB_KEY;
const TMDB_API = process.env.TMDB_BASE || 'https://api.themoviedb.org';
const COUNT = parseInt(process.env.COUNT || '3');          // antal backdrops per titel
const FIRST_SIZE = process.env.FIRST_SIZE || 'original';   // storlek på första backdropen
const EXTRA_SIZE = process.env.EXTRA_SIZE || 'w1280';      // storlek på övriga
const DIR = process.env.DATA_DIR || '/w';
const STATE = path.join(DIR, 'textless-backdrops-state.json');
const OVRF = path.join(DIR, 'overrides.json');
const REVF = path.join(DIR, 'reviewed.json');             // titlar du markerat som klara
const CACHE = path.join(DIR, 'cache');                      // förminskade kopior av Jellyfins backdrops
const WARM = process.env.WARM !== '0';                      // förladda alla bilder i bakgrunden
const BIG = 1280, SMALL = 200;
fs.mkdirSync(CACHE, { recursive: true });

for (const [k, v] of Object.entries({ JF_TOKEN, JF_USER: USER, TMDB_KEY: TMDB })) {
  if (!v) { console.error('Saknar miljövariabel ' + k); process.exit(1); }
}

const H = { Authorization: `MediaBrowser Client="backdrop-picker", Device="ronja", DeviceId="backdrop-picker", Version="1.0", Token="${JF_TOKEN}"` };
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

// ---------- Jellyfin ----------
async function jf(p, opts = {}) {
  const r = await fetch(JF + p, { ...opts, headers: { ...H, ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`Jellyfin ${r.status} (${p.split('?')[0]})`);
  return r;
}
const backdropsOf = async id => (await (await jf(`/Items/${id}/Images`)).json())
  .filter(i => i.ImageType === 'Backdrop').map(i => ({ index: i.ImageIndex ?? 0, tag: i.ImageTag || '' })).sort((a, b) => a.index - b.index);
const backdropCount = async id => (await backdropsOf(id)).length;

// ---------- Bildcache ----------
const cacheFile = (id, idx, tag, w) => path.join(CACHE, `${id}_${idx}_${tag}_${w}.jpg`);
async function getThumb(id, idx, tag, w) {
  const f = tag && cacheFile(id, idx, tag, w);
  if (f && fs.existsSync(f)) return fs.readFileSync(f);
  const r = await fetch(`${JF}/Items/${id}/Images/Backdrop/${idx}?maxWidth=${w}&quality=80${tag ? `&tag=${tag}` : ''}`);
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
const delBackdrop = (id, i) => jf(`/Items/${id}/Images/Backdrop/${i}`, { method: 'DELETE' });
const download = (id, p, size) => jf(`/Items/${id}/RemoteImages/Download?type=Backdrop&imageUrl=${encodeURIComponent(tmdbImg(p, size))}`, { method: 'POST' });
const moveToFirst = (id, i) => i > 0 ? jf(`/Items/${id}/Images/Backdrop/${i}/Index?newIndex=0`, { method: 'POST' }) : null;

let itemsCache = null, itemsAt = 0;
async function getItems(force) {
  if (!force && itemsCache && Date.now() - itemsAt < 10 * 60e3) return itemsCache;
  const j = await (await jf(`/Items?userId=${USER}&includeItemTypes=Movie,Series&recursive=true&fields=ProviderIds&sortBy=SortName`)).json();
  itemsCache = j.Items.map(i => ({ id: i.Id, name: i.Name, year: i.ProductionYear || null, type: i.Type, tmdb: i.ProviderIds?.Tmdb || null }));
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

const bdLang = i => i.ProviderName === 'TheTVDB' ? null : (i.Language || null);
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
    const r = await (await jf(`/Items/${it.id}/RemoteImages?type=Backdrop&includeAllLanguages=true`)).json();
    list = (r.Images || []).filter(i => i.Url && i.ProviderName !== 'TheMovieDb').map(i => ({
      file_path: i.Url, iso_639_1: bdLang(i), _rawLang: i.Language || null, vote_count: i.VoteCount || 0, vote_average: i.CommunityRating || 0,
      width: i.Width || 0, height: i.Height || 0, provider: i.ProviderName,
      thumb: i.ThumbnailUrl || (i.Url.includes('/fanart/') ? i.Url.replace('/fanart/', '/preview/') : null) }));
  } catch (e) { console.error('extra backdrops', it.name, e.message); }
  await fixTvdbLang(list, 'file_path', 'iso_639_1');
  extraCache.set(it.id, { at: Date.now(), list });
  return list;
}
const withExtras = (d, extra) => ({ ...d, backdrops: [...(d.backdrops || []), ...extra] });

// Önskad lista: [override, ...bästa textlösa], max COUNT
async function wantedPaths(it) {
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
      rest.sort((a, b) => (tier(a) - tier(b)) || (val(b) - val(a)) || ((widths[b] || 0) - (widths[a] || 0)) || (idx.get(a) - idx.get(b)));
      paths = ov ? [ov, ...rest] : rest;
      const seen = new Set(); paths = paths.filter(p => { const k = g[p] ?? p; if (seen.has(k)) return false; seen.add(k); return true; });
    }
  } catch (e) { console.error('dupes', e.message); }
  return paths.slice(0, COUNT);
}

// Full ersättning: ta bort alla, ladda första i full storlek, övriga mindre och parallellt
async function fullApply(it) {
  const paths = await wantedPaths(it);
  if (!paths.length) { setState(it.id, 'none'); return { status: 'none' }; }
  const n = await backdropCount(it.id);
  for (let i = n - 1; i >= 0; i--) await delBackdrop(it.id, i);
  await download(it.id, paths[0], FIRST_SIZE);
  await Promise.all(paths.slice(1).map(p => download(it.id, p, EXTRA_SIZE)));
  setState(it.id, paths);
  await refreshCache(it.id);
  return { status: 'ok', paths };
}

// Snabb väg för override: byt bara första bilden (om vi vet vad som ligger där)
async function setFirst(it, ov) {
  const st = load(STATE)[it.id];
  const n = await backdropCount(it.id);
  if (!Array.isArray(st) || st.length !== n) return fullApply(it);
  const paths = [...st];
  const i = paths.indexOf(ov);
  if (i === 0) return { status: 'ok', paths };
  if (i > 0) { await delBackdrop(it.id, i); paths.splice(i, 1); }   // ligger kvar i mindre storlek – ersätts av full storlek
  await download(it.id, ov, FIRST_SIZE);
  await moveToFirst(it.id, paths.length);
  paths.unshift(ov);
  while (paths.length > COUNT) { await delBackdrop(it.id, paths.length - 1); paths.pop(); }
  setState(it.id, paths);
  await refreshCache(it.id);
  return { status: 'ok', paths };
}

// ---------- Bakgrundsjobb per titel ----------
const busy = new Set(), lastResult = {};
function startJob(it, fn) {
  if (busy.has(it.id)) return false;
  busy.add(it.id);
  fn().then(r => { lastResult[it.id] = { ...r, at: Date.now() }; })
    .catch(e => { console.error(it.name, e.message); lastResult[it.id] = { status: 'error', error: e.message, at: Date.now() }; })
    .finally(() => busy.delete(it.id));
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
    if (process.env.SEASONS !== '0') {
      const series = items.filter(it => it.type === 'Series');
      job.total += series.length;
      for (const it of series) {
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

// ---------- Säsonger ----------
async function seasonsOf(seriesId) {
  const r = await (await jf(`/Shows/${seriesId}/Seasons?userId=${USER}&fields=BackdropImageTags`)).json();
  return (r.Items || []).map(x => ({ id: x.Id, name: x.Name, index: x.IndexNumber ?? 0,
    backdrops: (x.BackdropImageTags || []).length, tag: (x.BackdropImageTags || [])[0] || '', poster: (x.ImageTags || {}).Primary || '' }))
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
async function fanartTv(tvdb) {
  if (!FANART || !tvdb) return null;
  const hit = fanartCache.get(tvdb);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.data;
  const r = await fetch(`${process.env.FANART_BASE || 'https://webservice.fanart.tv'}/v3/tv/${tvdb}?api_key=${FANART}`);
  const data = r.ok ? await r.json() : null;
  if (!r.ok && r.status !== 404) console.error('Fanart', r.status);
  fanartCache.set(tvdb, { at: Date.now(), data });
  return data;
}
async function seasonInfo(seasonId) {
  const se = await (await jf(`/Users/${USER}/Items/${seasonId}`)).json();
  const sr = await (await jf(`/Users/${USER}/Items/${se.SeriesId}`)).json();
  const ids = sr.ProviderIds || {};
  const pt = (se.ImageTags || {}).Primary;
  return { n: se.IndexNumber ?? 0, seriesId: se.SeriesId, tmdb: ids.Tmdb || null, tvdb: ids.Tvdb || null,
    poster: pt ? `${JF}/Items/${seasonId}/Images/Primary?maxHeight=800&tag=${pt}` : null };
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
        body: JSON.stringify({ poster: `${JF}/Items/${se.id}/Images/Primary?maxHeight=800&tag=${se.poster}`, candidates: urls }),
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
    for (const i of idx) { if (list[i].episode && !b.episode) b.episode = list[i].episode; if (list[i].used) b.used = true; if (list[i].keyart) b.keyart = true; if (list[i].people != null) b.people = Math.max(b.people ?? -1, list[i].people); }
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
    || (tierB(x) - tierB(y)) || (valB(y) - valB(x)) || ((y.maxW ?? y.w ?? 0) - (x.maxW ?? x.w ?? 0)) || (xi - yi)).map(x => x[1]);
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
      const r = await (await jf(`/Items/${id}/RemoteImages?type=Backdrop&includeAllLanguages=true`)).json();
      (r.Images || []).map(i => ({ url: i.Url, thumb: i.ThumbnailUrl || '', provider: i.ProviderName, lang: bdLang(i), _rawLang: i.Language || null,
        w: i.Width || 0, h: i.Height || 0, votes: i.VoteCount || 0, group }))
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
    const r = await (await jf(`/Items/${seasonId}/RemoteImages?type=Primary&includeAllLanguages=true`)).json();
    (r.Images || []).map(i => ({ url: i.Url, thumb: i.ThumbnailUrl || '', provider: i.ProviderName, lang: i.Language || null,
      w: i.Width || 0, h: i.Height || 0, votes: i.VoteCount || 0, group: i.ProviderName === 'Fanart' ? 'fanart' : 'other' }))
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
  await jf(`/Items/${seasonId}/RemoteImages/Download?type=Primary&imageUrl=${encodeURIComponent(url)}`, { method: 'POST' });
}
async function setSeasonBackdrop(seasonId, url) {
  const old = await backdropsOf(seasonId);
  for (let i = old.length - 1; i >= 0; i--) await delBackdrop(seasonId, old[i].index);
  await jf(`/Items/${seasonId}/RemoteImages/Download?type=Backdrop&imageUrl=${encodeURIComponent(url)}`, { method: 'POST' });
  const used = load(USEDF); used[seasonId] = { url, at: Date.now() }; save(USEDF, used);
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
    const refs = [`${JF}/Items/${seriesId}/Images/Backdrop/0?maxWidth=500`, ...extra], urls = [...refs, ...cands.slice(0, 250 - refs.length).map(smallOf)];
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
    const generic = c.filter(x => (x.group === 'fanart' && x.label === 'Alla säsonger' || x.group === 'series') && !x.lang && !same.has(x.url));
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

// ---------- HTTP ----------
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const readBody = req => new Promise(resolve => {
  let d = ''; req.on('data', c => d += c); req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
});
const HTML_FILE = path.join(__dirname, 'index.html');

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    if (p === '/' && req.method === 'GET') return send(res, 200, fs.readFileSync(HTML_FILE, 'utf8'), 'text/html; charset=utf-8');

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
        const [dg, ep, ppl, ka, usedP, sp, tg] = await Promise.all([
          within('dubbletter', dupGroupsOf(bps.map(b => b.file_path)), null),
          isS ? within('avsnitt', episodesFor(it), {}) : {},
          within('personer', peopleOf(bps.filter(b => b.iso_639_1 === null).map(b => b.file_path).slice(0, 80)), {}),
          isS ? within('nyckelbilder', keyartFor(it), {}) : {},
          isS ? usedPathsFor(it).catch(() => new Set()) : new Set(),
          isS ? within('säsonger', seasonalFor(it), {}) : {},
          within('text', guessTextless(bps.filter(b => b.iso_639_1 !== null && !b.provider).map(b => b.file_path).slice(0, 40)), new Set()),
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
          pending,
          backdrops: (d.backdrops || []).sort((a, b) => ((a.iso_639_1 === null ? 0 : 1) - (b.iso_639_1 === null ? 0 : 1)) || ((sp[a.file_path] ? 1 : 0) - (sp[b.file_path] ? 1 : 0)) || rank(a, b))
            .map(b => ({ path: b.file_path, provider: b.provider || null, thumb: b.thumb || null, lang: tg.has(b.file_path) ? null : b.iso_639_1, textGuess: tg.has(b.file_path) || undefined, oneSeason: one || undefined, votes: b.vote_count, avg: b.vote_average, w: b.width, h: b.height, seasons: sp[b.file_path] || null, episode: ep[b.file_path] || null, used: usedP.has(b.file_path), people: ppl[b.file_path] ?? null, keyart: !!ka[b.file_path] }))
            .reduce((acc, b, i, all) => (i === 0 ? mergeDups(all, dg, overrideFor(it, load(OVRF)), Array.isArray(st) ? st : []) : acc), []),
        });
      }
      if (action === '/override' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body.path || !(/^\/[\w.-]+$/.test(body.path) || /^https?:\/\/[^\s"'<>]+$/.test(body.path))) return send(res, 400, { error: 'ogiltig bild' });
        if (busy.has(it.id)) return send(res, 409, { error: 'titeln uppdateras redan' });
        const ovr = load(OVRF); delete ovr[it.tmdb]; ovr[it.name] = body.path; save(OVRF, ovr);
        const rev = load(REVF); rev[it.id] = new Date().toISOString(); save(REVF, rev);
        startJob(it, () => setFirst(it, body.path));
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
      let r; try { r = await jf(`/Items/${m[1]}/Images/Primary?maxHeight=${hh}&quality=85`); } catch { return send(res, 404, { error: 'ingen affisch' }); }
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
  console.log(`Backdrop-väljaren lyssnar på port ${PORT}`);
  if (WARM) setTimeout(runWarm, 5000);
});
