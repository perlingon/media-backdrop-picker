// Finished backdrops (mirrored, moved, masked) and the blurred screen background, for clients that show them.
// media-image-matcher does the work (POST /mask); this file decides what to ask for, keeps the answers and hands them out.
//
// DATA_DIR/masks/<key>/     one folder per picture: meta.json, mask.png, <width>.webp, <layer>.webp
//                           key = start of the file's SHA-256, plus "-n" when it may not be mirrored,
//                           plus "-<variant>" for any but the usual one
// DATA_DIR/masks/index.json { tags: { "<itemId>/<tag>[~<variant>]": { key } | { unsupported } | { error } },
//                             variants: { <variant>: when a client last asked for it },
//                             follows: { content, baked, ready } } what of the recipe has reached every picture, and when
//
// A variant is another way to finish the same picture (variantOf). The usual one is always made. The others are made
// for the whole library once a client has asked for one, and cleared out when none has for VARIANT_KEPT.
//
// Jellyfin's tag changes when a picture is written again, even if it is the same picture. The key doesn't, so
// such a picture is only fetched and recognised, never worked out twice.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const WIDTHS = [1280, 1920];
const KINDS = ['movie', 'series', 'season'];
const VARIANT_KEPT = 60 * 864e5;
const RETRY = 10 * 60e3;          // a picture that failed is left alone this long, whoever asks for it

// The sides that can be faded so far for each placement, the usual ones first, and what they are called in a variant's
// name; media-image-matcher makes the masks
const FADES = {
  right: { 'left,bottom': '', 'left,right,bottom': 'lrb', none: 'whole' },
  center: { 'left,right': 'mid' },
};
const SIDES = ['left', 'right', 'top', 'bottom'];
// The layout whose background media-image-matcher makes for a placement when none is named
const USUAL_LAYOUT = { center: 'screensaver' };

/** What the recipe says about its layouts, for variantOf: { all, own }, own = those with a background of their own */
const layoutsIn = recipe => {
  const all = Object.keys(recipe.client?.layouts || {}).filter(k => k !== 'comment');
  return { all, own: all.filter(k => recipe.backgrounds?.[k]) };
};

/**
 * { name } for the variant that fade, shift, placement and layout (as in the address, or null) ask for; { error } when it
 * can't be made. '' = the usual one. A layout only counts when its background differs from the one made without it.
 */
function variantOf({ fade = null, shift = null, placement = null, layout = null } = {}, layouts = { all: [], own: [] }) {
  const fades = FADES[placement || 'right'];
  if (!fades) return { error: placement === 'left' ? 'placement left is not made yet: only right or center' : 'placement must be right, center or left' };
  if (shift && !['auto', 'none'].includes(shift)) return { error: 'shift must be auto or none' };
  const sides = fade === 'all' ? SIDES : (fade || Object.keys(fades)[0]).split(',').map(s => s.trim());
  if (fade !== 'none' && !sides.every(s => SIDES.includes(s))) return { error: `fade must be none, all, or some of: ${SIDES.join(', ')}` };
  const sorted = fade === 'none' ? 'none' : SIDES.filter(s => sides.includes(s)).join(',');
  if (!(sorted in fades)) return { error: `fade ${sorted} is not made yet with placement ${placement || 'right'}: only ${Object.keys(fades).join(' or ')}` };
  if (layout && !/^[a-z]{1,20}$/.test(layout)) return { error: 'layout must be the name of a layout in the recipe' };
  const usual = USUAL_LAYOUT[placement];
  const differs = layout && layout !== usual && layouts.all.includes(layout) && (usual || layouts.own.includes(layout));
  return { name: [fades[sorted], shift === 'none' && 'still', differs && 'at' + layout].filter(Boolean).join('-') };
}
/** What to ask media-image-matcher for. An older version ignores it, and leaves "asked" out of its answer */
const askFor = variant => {
  const words = variant.split('-');
  const { placement, fade } = CHOICES.find(c => c.name && words.includes(c.name)) || CHOICES[0];
  const layout = layoutOf(variant);
  return { fade, shift: words.includes('still') ? 'none' : 'auto', placement, ...(layout && { layout }) };
};
const layoutOf = variant => /(?:^|-)at([a-z]+)$/.exec(variant)?.[1] || null;
const CHOICES = Object.entries(FADES).flatMap(([placement, fades]) => Object.entries(fades).map(([fade, name]) => ({ placement, fade, name })));
const NAMES = new Set(CHOICES.flatMap(({ name }) => [name, [name, 'still'].filter(Boolean).join('-')]));
const isVariant = name => NAMES.has(name.replace(/(^|-)at[a-z]+$/, ''));

/** thumbs (thumbs.js): owns(item) = the title's thumb is one we make, settle(item) = make sure that owns() knows it.
 *  layouts() = layoutsIn the latest recipe, or null when it isn't known
 *  client() = what clients draw themselves, from the latest recipe; recipeChanged() = the one that media-image-matcher uses is another */
function createMasks({ media, matcher, dir, log = console, thumbs = null, layouts = () => null, client = () => null, recipeChanged = async () => {} }) {
  const ROOT = path.join(dir, 'masks'), INDEX = path.join(ROOT, 'index.json');
  fs.mkdirSync(ROOT, { recursive: true });
  let index;
  try { index = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { index = { tags: {} }; }
  const saveIndex = () => { fs.writeFileSync(INDEX + '.tmp', JSON.stringify(index)); fs.renameSync(INDEX + '.tmp', INDEX); };

  // ---------- versions: raised in media-image-matcher when the rules change, and new when one is pushed in backdrop-config ----------
  let versions = null, versionsAt = 0;
  async function currentVersions() {
    if (versions && Date.now() - versionsAt < 60e3) return versions;
    const r = await fetch(matcher + '/', { signal: AbortSignal.timeout(5000) }).catch(e => { throw new Error(`media-image-matcher does not answer (${e.message})`); });
    const v = (await r.json()).mask;
    if (!v) throw new Error('media-image-matcher saknar /mask');
    versions = { rules: v.rules, render: v.render, recipe: v.recipe, ...(v.baked && { baked: v.baked, content: v.content }) }; versionsAt = Date.now();
    return versions;
  }
  /** What a picture was made with. Only the background that the variant shows counts, so that a change of one layout's leaves the others */
  const stampOf = (v, variant = '') => `${v.rules}.${v.render}.${v.baked?.[layoutOf(variant) || USUAL_LAYOUT[askFor(variant).placement]] ?? v.baked?.[''] ?? v.recipe}`;
  const answered = a => `${a.rules}.${a.render}.${a.baked ?? a.recipe}`;

  // ---------- kept answers ----------
  const metas = new Map();
  function metaOf(key) {
    if (!metas.has(key)) {
      try { metas.set(key, JSON.parse(fs.readFileSync(path.join(ROOT, key, 'meta.json'), 'utf8'))); } catch { return null; }
    }
    return metas.get(key);
  }
  const at = (id, tag, variant = '') => `${id}/${tag}${variant && '~' + variant}`;
  const entryOf = (id, tag, variant) => index.tags[at(id, tag, variant)] || null;
  /** The variants every picture is to have. A layout that has left the recipe can't be asked for any more */
  const inRecipe = v => !layoutOf(v) || !layouts() || layouts().all.includes(layoutOf(v));
  const kept = () => ['', ...Object.keys(index.variants || {}).filter(v => isVariant(v) && inRecipe(v) && Date.now() - index.variants[v] < VARIANT_KEPT)];
  function askedFor(variant) {
    if (!variant || Date.now() - (index.variants?.[variant] || 0) < 864e5) return;      // once a day is enough
    index.variants = { ...index.variants, [variant]: Date.now() };
    saveIndex();
  }
  // Cards show the thumb, which can't be mirrored along with the backdrop, unless we make it ourselves
  const lockedOf = item => !!item.imageTags?.Thumb && !thumbs?.owns(item);

  const allDone = (item, tag, now) => kept().every(v => isDone(item, tag, now, v));
  function isDone(item, tag, now, variant) {
    const e = entryOf(item.id, tag, variant);
    if (!e || e.locked !== lockedOf(item)) return false;
    if (e.error) return false;
    // Whether a picture can be used at all has nothing to do with the recipe
    if (e.unsupported) return String(e.stamp).startsWith(`${now.rules}.${now.render}.`);
    return metaOf(e.key)?.stamp === stampOf(now, variant);
  }

  function store(key, answer, now, variant) {
    const folder = path.join(ROOT, key), fresh = folder + '.new';
    fs.rmSync(fresh, { recursive: true, force: true });
    fs.mkdirSync(fresh);
    const put = (name, b64) => fs.writeFileSync(path.join(fresh, name), Buffer.from(b64, 'base64'));
    put('mask.png', answer.mask);
    for (const [w, b64] of Object.entries(answer.images)) put(`${w}.webp`, b64);
    for (const l of answer.background.layers) if (/^[a-z]{1,20}$/.test(l.name)) put(`${l.name}.webp`, l.image);
    const d = answer.decision;
    const meta = {
      stamp: now, version: `${now}-${key.slice(0, 8)}${/^\w+-n(-|$)/.test(key) ? 'n' : ''}${variant && '-' + variant}`,
      rules: answer.rules, render: answer.render, recipe: answer.recipe,
      ...(answer.asked && { fade: answer.asked.fade, placement: answer.asked.placement }),
      mirror: d.mirror, shift: d.shift, fill: d.fill, fadeRight: d.fade_right, solidLeft: d.solid_left, solidRight: d.solid_right,
      ...(d.offset !== undefined && { offset: d.offset, solid: d.solid }),            // a picture in the middle
      widths: Object.keys(answer.images).map(Number).sort((a, b) => a - b),
      background: { layers: answer.background.layers.map(l => ({ name: l.name, blend: l.blend })), screen: answer.background.screen, picture: answer.background.picture, edges: answer.background.edges, client: answer.background.client },
    };
    fs.writeFileSync(path.join(fresh, 'meta.json'), JSON.stringify(meta));
    fs.rmSync(folder, { recursive: true, force: true });
    fs.renameSync(fresh, folder);
    metas.set(key, meta);
  }

  // ---------- working through the pictures, one at a time ----------
  async function makeOne(item, i, tag, variants) {
    const now = await currentVersions(), locked = lockedOf(item);
    const r = await media.fetchImage(item.id, 'Backdrop', i, { tag });
    if (!r.ok) throw new Error(`Jellyfin ${r.status}`);
    const data = Buffer.from(await r.arrayBuffer());
    // The server answers with whatever is at that place now, so make sure it was still the same picture
    const after = await media.getItem(item.id);
    if (after?.backdropTags[i] !== tag) return;
    const hash = crypto.createHash('sha256').update(data).digest('hex').slice(0, 32) + (locked ? '-n' : '');
    for (const v of variants) {
      try { await makeVariant(item, tag, data, hash + (v && '-' + v), v, stampOf(now, v), locked); }
      catch (err) { failedAt(item, i, tag, v, err); }
    }
  }
  async function makeVariant(item, tag, data, key, variant, now, locked) {
    if (metaOf(key)?.stamp !== now) {
      const m = await fetch(matcher + '/mask', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: data.toString('base64'), allowMirror: !locked, widths: WIDTHS, ...(variant && askFor(variant)) }), signal: AbortSignal.timeout(180e3) });
      const answer = await m.json().catch(() => ({}));
      if (!m.ok) throw new Error(`media-image-matcher ${m.status}: ${answer.error || ''}`);
      if (variant && (!answer.asked || (layoutOf(variant) && !('layout' in answer.asked)))) throw new Error('media-image-matcher is too old for ' + JSON.stringify(askFor(variant)));
      if (answer.unsupported) {
        index.tags[at(item.id, tag, variant)] = { unsupported: answer.unsupported, stamp: now, locked };
        return saveIndex();
      }
      store(key, answer, answered(answer), variant);
      status.made++;
    }
    index.tags[at(item.id, tag, variant)] = { key, locked };
    saveIndex();
  }
  function failedAt(item, i, tag, variant, err) {
    log.error(`mask ${item.id} #${i}${variant && ' ' + variant}: ${err.message}`);
    status.failed++;
    // An older answer is better than none, so it stays
    if (!entryOf(item.id, tag, variant)?.key) { index.tags[at(item.id, tag, variant)] = { error: err.message, at: Date.now(), locked: lockedOf(item) }; saveIndex(); }
  }

  async function makeItem(id) {
    const item = await media.getItem(id);
    const wanted = new Set((item?.backdropTags || []).map(t => at(id, t)));
    let gone = false;
    for (const k of Object.keys(index.tags)) if (k.startsWith(id + '/') && !wanted.has(k.split('~')[0])) { delete index.tags[k]; gone = true; }
    if (gone) saveIndex();
    if (!item || !KINDS.includes(item.kind)) return;
    await thumbs?.settle(item);
    const now = await currentVersions();
    for (const [i, tag] of item.backdropTags.entries()) {
      const todo = kept().filter(v => {
        const e = entryOf(id, tag, v);
        return !isDone(item, tag, now, v) && !(e?.error && Date.now() - e.at < RETRY);
      });
      if (!todo.length) continue;
      try { await makeOne(item, i, tag, todo); }
      catch (err) { todo.forEach(v => failedAt(item, i, tag, v, err)); }
    }
  }

  const status = { running: false, made: 0, failed: 0, sweepAt: null };
  // The latest pass through the whole library, for whoever follows it (the plugin's scheduled task)
  let pass = null;                  // { at, running, total, failed, stopped, error, left: ids not done yet }
  const queue = [];                 // item ids; what somebody is waiting for goes first
  const asked = new Set();          // those somebody is waiting for
  let working = false;
  function add(id, first) {
    if (first) asked.add(id);
    const i = queue.indexOf(id);
    if (i >= 0) { if (!first) return; queue.splice(i, 1); }
    if (first) queue.unshift(id); else queue.push(id);
    work();
  }
  async function work() {
    if (working) return;
    working = status.running = true;
    while (queue.length) {
      const id = queue.shift(); asked.delete(id);
      const failed = status.failed;
      try { await makeItem(id); } catch (e) { log.error(`mask ${id}: ${e.message}`); status.failed++; }
      if (pass?.left.delete(id)) {
        if (status.failed > failed) pass.failed++;
        if (!pass.left.size) pass.running = false;
      }
    }
    working = status.running = false;
  }

  // Everything in the library that lacks an answer for the current versions; also clears out what nothing uses
  let sweeping = null;
  function sweep() {
    if (sweeping) return sweeping;
    // One that is still being worked through is kept: the same pictures are missing
    if (!pass?.running) pass = { at: Date.now(), running: true, total: 0, failed: 0, stopped: false, error: null, left: new Set() };
    const mine = pass;
    return sweeping = doSweep(mine)
      .catch(e => { log.error('masks: ' + e.message); mine.error = e.message; mine.running = mine.left.size > 0; return { error: e.message }; })
      .finally(() => { sweeping = null; });
  }
  /** Leaves the rest of the pass for another time. What clients and new choices have asked for is made anyway */
  function stop() {
    if (!pass?.running) return;
    for (const id of pass.left) { const i = queue.indexOf(id); if (i >= 0 && !asked.has(id)) queue.splice(i, 1); }
    pass.total -= pass.left.size; pass.left.clear(); pass.running = false; pass.stopped = true;
  }
  /** Called every few seconds: what is pushed in backdrop-config is worked out for the whole library at once, and not only at night */
  async function follow() {
    if (sweeping) return;
    versionsAt = 0;
    const v = await currentVersions();
    if (!v.baked) return;                       // an older media-image-matcher, where the recipe is part of the image
    const was = index.follows || {}, baked = JSON.stringify(v.baked);
    if (was.content !== v.content) await recipeChanged();
    if (was.baked !== baked || (!was.ready && !pass)) {             // also after a restart in the middle of it
      const { error, queued } = await sweep();
      if (error) return;                        // the next time, then
      index.follows = { content: v.content, baked, ready: queued ? null : Date.now() };
    } else if (was.content !== v.content) index.follows = { ...was, content: v.content, ready: was.ready && Date.now() };
    else if (was.ready || pass?.running || pass?.stopped) return;
    else index.follows = { ...was, ready: Date.now() };
    saveIndex();
  }
  async function doSweep(mine) {
    const now = await currentVersions();
    const titles = await media.listItems({ kinds: ['movie', 'series'] }), items = [...titles];
    let complete = true;
    for (const s of titles.filter(t => t.kind === 'series')) {
      try { items.push(...await media.listItems({ seriesId: s.id })); } catch (e) { complete = false; log.error(`masks, seasons of ${s.id}: ${e.message}`); }
    }
    for (const it of titles) await thumbs?.settle(it).catch(e => log.error(`masks, thumb of ${it.id}: ${e.message}`));
    const todo = items.filter(it => it.backdropTags.some(t => !allDone(it, t, now)));
    // Never clear anything on a list that could be cut short
    if (complete && titles.length) {
      const live = new Set(items.flatMap(it => it.backdropTags.map(t => at(it.id, t))));
      const variants = kept();
      for (const v of Object.keys(index.variants || {})) if (!variants.includes(v)) delete index.variants[v];
      for (const k of Object.keys(index.tags)) {
        const [picture, variant = ''] = k.split('~');
        if (!live.has(picture) || !variants.includes(variant)) delete index.tags[k];
      }
      saveIndex();
      const used = new Set(Object.values(index.tags).map(e => e.key));
      if (!working) for (const f of fs.readdirSync(ROOT, { withFileTypes: true })) {
        if (f.isDirectory() && /^[0-9a-f]{32}(-[a-z]+)*(\.new)?$/.test(f.name) && !used.has(f.name)) {
          fs.rmSync(path.join(ROOT, f.name), { recursive: true, force: true }); metas.delete(f.name);
        }
      }
    }
    if (!mine.stopped) {
      for (const it of todo) if (!mine.left.has(it.id)) { mine.left.add(it.id); mine.total++; }
      todo.forEach(it => add(it.id));
      mine.running = mine.left.size > 0;
    }
    status.sweepAt = Date.now();
    log.log(`Masker: ${todo.length} av ${items.length} titlar och säsonger att räkna`);
    return { items: items.length, queued: todo.length };
  }

  // ---------- what clients ask for ----------
  /** Every finished picture, so a client knows before it draws anything which ones are mirrored */
  function list() {
    const ready = new Set(), mirrored = new Set();
    let v = null;
    for (const [k, e] of Object.entries(index.tags)) {
      const meta = !k.includes('~') && e.key && metaOf(e.key);     // the variants are turned the same way
      if (!meta) continue;
      const tag = k.slice(k.indexOf('/') + 1);
      ready.add(tag);
      if (meta.mirror) mirrored.add(tag);
      if (!v || meta.rules > v.rules) v = meta;
    }
    return { rules: v?.rules ?? versions?.rules ?? null, ready: [...ready], mirrored: [...mirrored] };
  }

  /** Somebody looks at a picture that is waiting to be made again: it goes first, but once is enough */
  const hurried = new Map();
  function hurry(id, meta, picture, variant) {
    const now = versions && stampOf(versions, variant);
    if (!now || meta.stamp === now || hurried.get(picture) === now) return;
    if (hurried.size > 5000) hurried.clear();
    hurried.set(picture, now);
    add(id, true);
  }

  /** The answer for a picture; { status } when there is none. Never waits for one to be made */
  async function get(id, tag, variant = '') {
    askedFor(variant);
    const e = entryOf(id, tag, variant), meta = e?.key && metaOf(e.key);
    if (meta) {
      const { stamp: _, ...rest } = meta;
      hurry(id, meta, at(id, tag, variant), variant);
      // Made with older rules or an older recipe than now, and not made again yet: the background layers
      // are then not the ones the recipe gives, so a client that can bakes its own meanwhile
      const outdated = !!versions && meta.stamp !== stampOf(versions, variant);
      return { itemId: id, tag, ...rest, ...(outdated && { outdated }), background: { ...rest.background, client: client() || rest.background.client } };
    }
    if (e?.unsupported) return { status: 'unsupported', reason: e.unsupported };
    if (e?.error && Date.now() - e.at < RETRY) return { status: 'failed' };
    const item = await media.getItem(id);
    if (!item || !KINDS.includes(item.kind)) return { status: 'unsupported', reason: 'kind' };
    if (!item.backdropTags.includes(tag)) return { status: 'stale' };
    add(id, true);
    return { status: 'queued' };
  }

  /** Whether a backdrop is shown mirrored, by the current rules. null = not known yet, and is being worked out */
  async function mirrored(item, tag) {
    const e = entryOf(item.id, tag);
    const now = await currentVersions();
    if (isDone(item, tag, now)) return !!(e.key && metaOf(e.key).mirror);
    // The recipe only changes what is behind the picture
    if (e?.key && e.locked === lockedOf(item) && metaOf(e.key)?.stamp.startsWith(`${now.rules}.${now.render}.`)) return metaOf(e.key).mirror;
    if (e?.error && e.locked === lockedOf(item) && Date.now() - e.at < RETRY) return false;
    add(item.id, true);
    return null;
  }

  /** { file, type, version } for one of the pictures: image (the nearest width), mask, or a background layer by its name */
  function file(id, tag, what, width, variant = '') {
    const e = entryOf(id, tag, variant), meta = e?.key && metaOf(e.key);
    if (!meta || !(what === 'mask' || what === 'image' || meta.background.layers.some(l => l.name === what))) return null;
    let name = `${what}.webp`;
    if (what === 'mask') name = 'mask.png';
    if (what === 'image') name = `${meta.widths.find(w => w >= (width || 0)) || meta.widths.at(-1)}.webp`;
    const f = path.join(ROOT, e.key, name);
    return fs.existsSync(f) ? { file: f, type: what === 'mask' ? 'image/png' : 'image/webp', version: meta.version } : null;
  }

  return {
    list, get, mirrored, file, sweep, stop, follow,
    changed: id => add(id, true),
    /** The layouts whose own background clients ask for */
    layouts: () => [...new Set(kept().map(layoutOf).filter(Boolean))],
    status: () => ({ ...status, waiting: queue.length, pictures: Object.entries(index.tags).filter(([k, e]) => e.key && !k.includes('~')).length, variants: kept().filter(Boolean), versions,
      follows: { content: index.follows?.content ?? null, ready: index.follows?.ready ?? null },
      pass: pass && { at: pass.at, running: pass.running, total: pass.total, done: pass.total - pass.left.size, failed: pass.failed, stopped: pass.stopped, error: pass.error } }),
  };
}

module.exports = { createMasks, layoutsIn, variantOf };
