// Thumbs (the 16:9 pictures on cards) made of a title's backdrop and logo, for titles that are finished.
// media-image-matcher draws them (POST /thumb); this file decides who gets one, writes it to the media server and keeps
// a copy of the thumb it takes the place of, so that it can be put back.
//
// DATA_DIR/thumbs/settings.json  { mode, backdrop }: off = none, missing = only titles without a thumb, prefer = also instead of others;
//                                chosen = the title's first backdrop, other = its second, so that the card isn't the same picture
// DATA_DIR/thumbs/made.json      by item id: { tag, sha, from, sources, at, before }: which thumb is ours, what it was made of
//                                (from = the tags then, sources = the files themselves) and the copy, null if there was none
// DATA_DIR/thumbs/choices.json   by item id: 'made', 'kept' or { url } of one that was found, what the user has picked for a title. It goes before the mode
// DATA_DIR/thumbs/backup/        the copies
//
// The mode says how it should be, so a title whose thumb no longer should be ours gets its old one back.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MODES = ['off', 'missing', 'prefer'], BACKDROPS = ['chosen', 'other'];
const RETRY = 10 * 60e3;             // a title that failed is left alone this long, unless a pass comes to it

/** logoOf(item): { version, data } of a logo made for being baked in, or null for the title's own. finished(id): is there nothing left to decide about the title? mirrored(item, tag): how the backdrop is shown, null while
 *  that is being worked out. written(id): called when the media server has a new thumb */
function createThumbs({ media, matcher, dir, finished, logoOf = async () => null, mirrored = async () => false, written = () => {}, log = console, patience = 180e3, pause = 1000 }) {
  const ROOT = path.join(dir, 'thumbs'), SETTINGS = path.join(ROOT, 'settings.json'), MADE = path.join(ROOT, 'made.json'), CHOICES = path.join(ROOT, 'choices.json'), BACKUP = path.join(ROOT, 'backup');
  fs.mkdirSync(BACKUP, { recursive: true });
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const write = (f, o) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o)); fs.renameSync(f + '.tmp', f); };
  let { mode, backdrop: which } = read(SETTINGS) || {};
  if (!MODES.includes(mode)) mode = 'off';
  if (!BACKDROPS.includes(which)) which = 'chosen';
  /** The number of the backdrop to use. One that is alone is used anyway */
  const nr = item => which === 'other' && item.backdropTags.length > 1 ? 1 : 0;
  const made = read(MADE) || {}, choices = read(CHOICES) || {}, failed = new Map();
  /** How it should be for one title: as picked, else as the mode says */
  const modeOf = id => choices[id]?.url ? 'found' : choices[id] === 'made' ? 'prefer' : choices[id] === 'kept' ? 'off' : mode;
  const forget = id => { if (id in choices) { delete choices[id]; write(CHOICES, choices); } };
  const save = () => write(MADE, made);
  const sha = b => crypto.createHash('sha256').update(b).digest('hex').slice(0, 32);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  let one = Promise.resolve();         // one write at a time
  const alone = act => { const p = one.then(act); one = p.catch(() => {}); return p; };

  async function rulesNow() {
    const r = await fetch(matcher + '/', { signal: AbortSignal.timeout(5000) });
    const v = (await r.json()).thumb;
    if (!v) throw new Error('media-image-matcher saknar /thumb och behöver uppdateras');
    return v;
  }
  async function picture(id, type, tag, index = 0) {
    const r = await media.fetchImage(id, type, index, { tag });
    if (!r.ok) throw new Error(`Jellyfin ${r.status} (${type})`);
    return { data: Buffer.from(await r.arrayBuffer()), type: (r.headers.get('content-type') || 'image/jpeg').split(';')[0] };
  }

  /** Whether the thumb the title has is ours, by its tag */
  const isOurs = item => !!item.imageTags?.Thumb && made[item.id]?.tag === item.imageTags.Thumb;
  /** Whether the title's thumb is, or is about to be, one of ours: such a card can follow a mirrored backdrop. One that was found has words in it and can't */
  const owns = item => (isOurs(item) && !made[item.id].url) || (modeOf(item.id) === 'prefer' && !!item.imageTags?.Logo && !!item.backdropTags?.length && finished(item.id));
  /** The media server can give a file a new tag though nothing has changed in it. Known again by what is in it */
  async function settle(item) {
    const m = made[item.id], tag = item.imageTags?.Thumb;
    if (!m?.sha || !tag || m.tag === tag) return;
    if (sha((await picture(item.id, 'Thumb', tag)).data) === m.sha) { m.tag = tag; save(); }
  }

  /** What was there before comes back, and we forget the title. A thumb somebody else has put there since stays */
  async function putBack(item) {
    const m = made[item.id], tag = item.imageTags?.Thumb;
    if (!m) return false;
    if (tag && isOurs(item)) {
      if (m.before) await media.setImage(item.id, 'Thumb', fs.readFileSync(path.join(BACKUP, m.before.file)), m.before.type);
      else await media.deleteImage(item.id, 'Thumb', 0);
    }
    delete made[item.id]; save();
    if (m.before) fs.rmSync(path.join(BACKUP, m.before.file), { force: true });
    return true;
  }

  /** media-image-matcher's drawing of a thumb. backdrop and logo are { url } or { image: base64 } */
  async function draw(backdrop, logo, mirror) {
    const r = await fetch(matcher + '/thumb', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000), body: JSON.stringify({ backdrop, logo, mirror }) });
    if (r.status === 404 || r.status === 501) throw new Error('media-image-matcher saknar /thumb och behöver uppdateras');
    const answer = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('media-image-matcher: ' + (answer.error || r.status));
    return Buffer.from(answer.image, 'base64');
  }

  /** Writes data as the thumb of now, and keeps a copy of the one it takes the place of. note(item): what it was made of */
  async function place(id, now, data, type, note) {
    const old = made[id], ours = isOurs(now);
    let before = ours ? old.before : null;
    if (now.imageTags?.Thumb && !ours) {                                    // the copy is always of the latest that wasn't ours
      const theirs = await picture(id, 'Thumb', now.imageTags.Thumb), file = `${id}-${Date.now()}`;
      fs.writeFileSync(path.join(BACKUP, file), theirs.data);
      before = { file, type: theirs.type };
    }
    // Noted before it is written, so that the copy is found again whatever happens in between
    made[id] = { tag: null, sha: sha(data), ...note(now), at: Date.now(), before }; save();
    try { await media.setImage(id, 'Thumb', data, type); }
    catch (e) {
      if (old) made[id] = old; else delete made[id];
      save();
      if (before && before !== old?.before) fs.rmSync(path.join(BACKUP, before.file), { force: true });
      throw e;
    }
    if (old?.before && old.before !== before) fs.rmSync(path.join(BACKUP, old.before.file), { force: true });
    const after = await media.getItem(id);
    if (!after?.imageTags.Thumb) throw new Error('Jellyfin sparade inte bilden');
    Object.assign(made[id], { tag: after.imageTags.Thumb, ...note(after) }); save();
    return 'made';
  }
  /** The thumb that was picked among those found */
  const placeFound = id => alone(async () => {
    const now = await media.getItem(id), url = choices[id]?.url;
    if (!now || !url) return 'none';
    await settle(now);
    if (isOurs(now) && made[id].url === url) return 'ok';
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) }), type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !type.startsWith('image/')) throw new Error(`thumben kunde inte hämtas (${r.status})`);
    return place(id, now, Buffer.from(await r.arrayBuffer()), type, () => ({ from: url, sources: url, url }));
  });

  /** Makes the title's thumb what it should be. Returns made, restored, ok or none */
  async function make(id, rules) {
    let item = await media.getItem(id);
    if (!item) return 'none';
    await settle(item);
    const mode = modeOf(id);
    const ready = i => !!i.imageTags?.Logo && i.backdropTags.length > 0;
    const others = i => !!i.imageTags?.Thumb && !isOurs(i);
    // Ours stays while the title waits for a new decision, but not when what it was made of is gone
    if (mode === 'off' || (mode !== 'found' && !ready(item)) || (mode === 'missing' && (others(item) || made[id]?.before)))
      return made[id] && await alone(async () => putBack(await media.getItem(id) || item)) ? 'restored' : 'none';
    if (!finished(id)) return 'none';
    if (mode === 'found') return placeFound(id);
    rules ??= await rulesNow();
    let mirror;
    for (const until = Date.now() + patience; ;) {
      mirror = await mirrored(item, item.backdropTags[nr(item)]);
      if (mirror !== null) break;
      if (Date.now() > until) throw new Error('masken till backdropen blev inte klar');
      await sleep(pause);
      item = await media.getItem(id);
      if (!item || !ready(item)) return 'none';
    }
    return alone(async () => {
      const now = await media.getItem(id);
      if (!now || now.backdropTags[nr(now)] !== item.backdropTags[nr(item)] || now.imageTags.Logo !== item.imageTags.Logo) { add(id); return 'none'; }    // changed meanwhile
      await settle(now);
      if (modeOf(id) === 'off' || (modeOf(id) === 'missing' && others(now))) return 'none';
      const baked = await logoOf(now), stamp = i => [i.backdropTags[nr(i)], baked?.version || i.imageTags.Logo, mirror, rules].join('|');
      const old = made[id], from = stamp(now), ours = isOurs(now);
      if (ours && old.from === from) return 'ok';
      const backdrop = (await picture(id, 'Backdrop', now.backdropTags[nr(now)], nr(now))).data, logo = baked?.data || (await picture(id, 'Logo', now.imageTags.Logo)).data;
      const sources = [sha(backdrop), sha(logo), mirror, rules].join('|');
      if (ours && old.sources === sources) { old.from = from; save(); return 'ok'; }          // only the tags are new
      const data = await draw({ image: backdrop.toString('base64') }, { image: logo.toString('base64') }, mirror);
      return place(id, now, data, 'image/jpeg', i => ({ from: stamp(i), sources }));
    });
  }
  async function makeAndTell(id, rules) {
    try {
      const r = await make(id, rules);
      failed.delete(id);
      if (r === 'made' || r === 'restored') written(id);
      return r;
    } catch (e) { failed.set(id, Date.now()); throw e; }
  }

  // ---------- one title at a time, when something has changed ----------
  const queue = [];
  let working = false;
  function add(id) { if (!queue.includes(id)) queue.push(id); work(); }
  async function work() {
    if (working) return;
    working = true;
    await null;
    while (queue.length) {
      const id = queue.shift();
      try { await makeAndTell(id); } catch (e) { log.error(`thumb ${id}: ${e.message}`); }
    }
    working = false;
  }
  function changed(id) {
    if (modeOf(id) === 'off' && !made[id]) return;
    if (Date.now() - (failed.get(id) || 0) > RETRY) add(id);
  }

  // ---------- the library ----------
  const active = () => mode !== 'off' || Object.keys(made).length > 0 || Object.values(choices).some(c => c !== 'kept');
  let job = { running: false, done: 0, total: 0, made: 0, restored: 0, failed: 0, stopped: false, error: null, finished: null };
  async function run() {
    if (job.running) return;
    const mine = job = { running: true, done: 0, total: 0, made: 0, restored: 0, failed: 0, stopped: false, error: null, finished: null };
    try {
      const items = !active() ? [] : await media.listItems({ kinds: ['movie', 'series'] });
      const todo = items.filter(i => made[i.id] || (modeOf(i.id) === 'found' && finished(i.id)) || (modeOf(i.id) !== 'off' && finished(i.id) && i.imageTags?.Logo && i.backdropTags.length && (modeOf(i.id) === 'prefer' || !i.imageTags.Thumb)));
      const rules = todo.some(i => modeOf(i.id) !== 'off') ? await rulesNow() : null;
      // Titles that are gone, but never on an empty list
      const live = new Set(items.map(i => i.id));
      if (items.length) for (const id of Object.keys(made)) if (!live.has(id)) {
        if (made[id].before) fs.rmSync(path.join(BACKUP, made[id].before.file), { force: true });
        delete made[id]; save();
      }
      if (items.length) for (const id of Object.keys(choices)) if (!live.has(id)) forget(id);
      mine.total = todo.length;
      let inARow = 0;
      for (const it of todo) {
        if (mine.stopped) break;
        try { const r = await makeAndTell(it.id, rules ?? undefined); if (r in mine) mine[r]++; inARow = 0; }
        catch (e) {
          log.error(`thumb ${it.name}: ${e.message}`);
          mine.failed++;
          if (++inARow >= 5) throw new Error('fem titlar i rad misslyckades, senast: ' + e.message);
        }
        mine.done++;
      }
    } catch (e) { mine.error = e.message; log.error('thumbs: ' + e.message); }
    mine.running = false; mine.finished = Date.now();
  }

  return { run, changed, owns, settle, draw, active, stop: () => { job.stopped = true; }, job: () => job,
    /** 'made' = ours, 'kept' = the one that was there, or none, { url } = one that was found. The thumb itself follows when changed() is called */
    choose(id, what) { choices[id] = what?.url ? { url: what.url } : what; failed.delete(id); write(CHOICES, choices); },
    /** What there is to pick from: is there one that isn't ours, is ours the one in use, and which one the title gets if nobody picks */
    options(item) {
      const kept = isOurs(item) ? !!made[item.id].before : !!item.imageTags?.Thumb, m = modeOf(item.id);
      return { kept, ours: isOurs(item), ...m === 'found' && { url: choices[item.id].url }, gets: m === 'found' ? 'found' : m === 'prefer' || (m === 'missing' && !kept) ? 'made' : 'kept', other: which === 'other' };
    },
    /** The one that isn't ours, as { data, type }, or null */
    async kept(item) {
      if (!isOurs(item)) return item.imageTags?.Thumb ? picture(item.id, 'Thumb', item.imageTags.Thumb) : null;
      const b = made[item.id].before;
      return b && { data: fs.readFileSync(path.join(BACKUP, b.file)), type: b.type };
    },
    /** Back to the thumb that was there before ours */
    undo: async id => {
      forget(id);
      if (!made[id]) return false;
      const item = await media.getItem(id);
      if (!item) return false;
      await settle(item);
      const done = await alone(() => putBack(item));
      if (done) written(id);
      return done;
    },
    change(body) {
      if (MODES.includes(body.mode)) mode = body.mode;
      if (BACKDROPS.includes(body.backdrop)) which = body.backdrop;
      failed.clear(); write(SETTINGS, { mode, backdrop: which });
      return { mode, backdrop: which };
    },
    status: () => ({ mode, backdrop: which, made: Object.keys(made).length, job }) };
}

module.exports = { createThumbs };
