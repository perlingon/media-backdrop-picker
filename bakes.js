// The logos other services ask for, up to three per title: the title's own (main, what the media server has), and two in one
// tone for small sizes and for baking into pictures: dark (a light logo, for dark backgrounds) and light (a dark one).
// logos.js says which logo they are made from; media-image-matcher makes them (POST /logo/bake).
//
// DATA_DIR/logos/baked/index.json   by item id: { from, version, width, height } or { from, none: why }. from = what it was made of and by which rules
// DATA_DIR/logos/baked/<item id>-dark.png, -light.png
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KINDS = ['dark', 'light'];

/** sources(id): the logos to try, the best first, as { url } or { tag } for the one in the media server */
function createBakes({ media, matcher, dir, sources, log = console }) {
  const ROOT = path.join(dir, 'logos', 'baked'), INDEX = path.join(ROOT, 'index.json');
  fs.mkdirSync(ROOT, { recursive: true });
  let index;
  try { index = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { index = {}; }
  const save = () => { fs.writeFileSync(INDEX + '.tmp', JSON.stringify(index)); fs.renameSync(INDEX + '.tmp', INDEX); };
  const fileOf = (id, kind) => path.join(ROOT, `${id}-${kind}.png`);
  const clear = id => KINDS.forEach(k => fs.rmSync(fileOf(id, k), { force: true }));

  let rules = null, rulesAt = 0;
  async function rulesNow() {
    if (rules && Date.now() - rulesAt < 60e3) return rules;
    const v = (await (await fetch(matcher + '/', { signal: AbortSignal.timeout(5000) })).json()).logo;
    if (!v) throw new Error('media-image-matcher saknar /logo och behöver uppdateras');
    rulesAt = Date.now();
    return rules = v;
  }
  async function bake(id, s) {
    let body = { url: s.url };
    if (!s.url) {
      const r = await media.fetchImage(id, 'Logo', 0, { tag: s.tag });
      if (!r.ok) throw new Error(`Jellyfin ${r.status} (Logo)`);
      body = { image: Buffer.from(await r.arrayBuffer()).toString('base64') };
    }
    const r = await fetch(matcher + '/logo/bake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    if (r.status === 404 || r.status === 501) throw new Error('media-image-matcher saknar /logo/bake och behöver uppdateras');
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('media-image-matcher: ' + (j.error || r.status));
    return j;
  }

  const running = new Map();
  /** Makes the two if they are missing or what they are made from has changed. Answers with the line in the index */
  function make(id) {
    if (!running.has(id)) running.set(id, (async () => {
      const list = sources(id), from = JSON.stringify([await rulesNow(), ...list.map(s => s.url || s.tag)]);
      if (index[id]?.from === from) return index[id];
      let made = null, none = list.length ? null : 'no logo';
      for (const s of list) {
        const j = await bake(id, s);
        if (!j.unsupported) { made = j; break; }
        none ||= j.unsupported;
      }
      if (made) {
        const data = KINDS.map(k => Buffer.from(made[k], 'base64'));
        KINDS.forEach((k, i) => { fs.writeFileSync(fileOf(id, k) + '.tmp', data[i]); fs.renameSync(fileOf(id, k) + '.tmp', fileOf(id, k)); });
        index[id] = { from, version: crypto.createHash('sha256').update(data[0]).digest('hex').slice(0, 12), width: made.width, height: made.height };
      } else { clear(id); index[id] = { from, none }; }
      save();
      return index[id];
    })().finally(() => running.delete(id)));
    return running.get(id);
  }

  let job = { running: false, done: 0, total: 0, failed: 0, stopped: false, error: null };
  /** Every title in ids; the others' are thrown away */
  async function run(ids) {
    if (job.running) return;
    const mine = job = { running: true, done: 0, total: ids.length, failed: 0, stopped: false, error: null };
    const live = new Set(ids);
    if (ids.length) for (const id of Object.keys(index)) if (!live.has(id)) { clear(id); delete index[id]; }
    let inARow = 0;
    for (const id of ids) {
      if (mine.stopped) break;
      try { await make(id); inARow = 0; }
      catch (e) {
        log.error(`bakad logotyp ${id}: ${e.message}`);
        mine.failed++;
        if (++inARow >= 5) { mine.error = 'fem titlar i rad misslyckades, senast: ' + e.message; break; }
      }
      mine.done++;
    }
    mine.running = false;
  }

  /** { dark, light } as they would be with that candidate as the title's logo, without keeping them. null if none can be made */
  async function tryOut(id, url) {
    for (const s of sources(id, url)) {
      const j = await bake(id, s);
      if (!j.unsupported) return Object.fromEntries(KINDS.map(k => [k, Buffer.from(j[k], 'base64')]));
    }
    return null;
  }

  return { make, run, tryOut, stop: () => { job.stopped = true; }, job: () => job,
    changed: id => { make(id).catch(e => log.error(`bakad logotyp ${id}: ${e.message}`)); },
    /** { file, version } of a finished one, or null */
    file: (id, kind) => index[id]?.version && KINDS.includes(kind) ? { file: fileOf(id, kind), version: index[id].version } : null };
}

module.exports = { createBakes };
