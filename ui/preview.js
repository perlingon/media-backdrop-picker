// Förhandsvisningen: bakgrunden, den maskade bilden och logotypen som en klient ritar dem, efter receptet som följer med masken.
// Samma steg som demosidan i media-image-matcher (backdrop_mask/demo.html), utan glow
const TMDB_IMG = 'https://image.tmdb.org/t/p/';
const full = (p, size) => /^https?:/.test(p) ? p : TMDB_IMG + size + p;

// ---------- logotypen ----------
/** Logotypen utan sin tomma kant. crop = filen är redan beskuren */
function logoBox(src, seen, isCropped) {
  const img = el('img'), box = el('div', 'crop'); img.alt = ''; img.src = src;
  if (seen && !seen.empty) {
    const [x, y, w, h] = isCropped ? [0, 0, seen.box[2], seen.box[3]] : seen.box, W = isCropped ? w : seen.width, H = isCropped ? h : seen.height;
    box.style.setProperty('--a', w / h);
    Object.assign(img.style, { width: W / w * 100 + '%', height: H / h * 100 + '%', left: -x / w * 100 + '%', top: -y / h * 100 + '%' });
  } else { box.style.setProperty('--a', 2.5); Object.assign(img.style, { width: '100%', height: '100%', objectFit: 'contain' }); }
  // Blinkar tills bilden är inläst
  if (!img.complete) { box.classList.add('loading'); img.onload = img.onerror = () => box.classList.remove('loading'); }
  box.append(img);
  return box;
}
/** En logotyp utan färger vänds när den syns dåligt och kontrasten då blir bättre */
function inverts(seen, behind) {
  if (!seen?.grey || seen.opaque) return false;
  const contrast = level => { const a = level ** 2.2; return (Math.max(a, behind) + .05) / (Math.min(a, behind) + .05); };
  return contrast(seen.level) < 3 && contrast(1 - seen.level) > contrast(seen.level);
}

// ---------- bakgrunden ----------
const limited = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const pc = v => v * 100 + '%';
const isRules = l => typeof l?.width === 'object' && typeof l?.right === 'object';
/** Var den skarpa bilden ligger, i andelar av ytan */
function place(baked, shape) {
  const l = baked?.client?.layouts?.detail;
  if (!isRules(l)) return { left: 1 - Math.min(16 / 9 / shape, .8), top: 0, width: Math.min(16 / 9 / shape, .8) };
  const width = limited(l.width.height / shape, l.width.min, l.width.max), gap = limited(l.right.extra * Math.max(1 - 16 / 9 / shape, 0) + l.right.base, l.right.min, l.right.max);
  return { left: 1 - gap - width, top: l.top, width };
}
const FADES = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
function layoutMask(mask) {
  const sides = Object.entries(mask || {}).filter(([side, m]) => side in FADES && m?.whole > 0);
  const step = (m, t) => `rgb(0 0 0 / ${(t * t * (3 - 2 * t)).toFixed(3)}) ${pc(m.gone + (Math.max(m.whole, m.gone) - m.gone) * t)}`;
  return sides.length ? { maskImage: sides.map(([side, m]) => `linear-gradient(to ${FADES[side]}, ${Array.from({ length: 9 }, (_, i) => step(m, i / 8)).join(', ')})`).join(', '), maskComposite: 'intersect' } : {};
}
let grainUrl = null, grainFor = '';
function grain(g) {
  const key = JSON.stringify(g);
  if (grainFor === key) return grainUrl;
  const n = g.tile, m = n / g.clump_size, c = el('canvas'); c.width = c.height = n;
  const x = c.getContext('2d'), im = x.createImageData(n, n);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()), coarse = Float32Array.from({ length: m * m }, gauss);
  for (let y = 0; y < n; y++) for (let i = 0; i < n; i++) {
    const u = i / g.clump_size, v = y / g.clump_size, a = u | 0, b = v | 0, a1 = (a + 1) % m, b1 = (b + 1) % m, fx = u - a, fy = v - b;
    const lump = (coarse[b * m + a] * (1 - fx) + coarse[b * m + a1] * fx) * (1 - fy) + (coarse[b1 * m + a] * (1 - fx) + coarse[b1 * m + a1] * fx) * fy, k = (y * n + i) * 4;
    im.data[k] = im.data[k + 1] = im.data[k + 2] = 128 + (gauss() * (1 - g.clumping) + lump * g.clump_boost * g.clumping) * 127 * g.contrast / 2; im.data[k + 3] = 255;
  }
  x.putImageData(im, 0, 0);
  grainFor = key;
  return grainUrl = c.toDataURL();
}
const loadImage = async src => { const im = new Image(); im.src = src; await im.decode(); return im; };

/** Vinjettens steg som [plats, mörker]. Masker som gjordes med ett äldre recept har dem redan så, nyare har { name, at, darkness } */
const vignetteSteps = v => (Array.isArray(v?.stops) ? v.stops : []).map(s => Array.isArray(s) ? s : [s?.at, s?.darkness]).filter(s => Number.isFinite(s[0]) && Number.isFinite(s[1]));

/** Allt som ritas i en yta. baked = receptet och bilderna, eller null: då bara bilden (plain) med en suddig kopia bakom.
 *  Svarar med hur ljust det är där logotypen ligger, 0 till 1 */
function paintInto(canvas, baked, plain, shape) {
  const add = (style, tag = 'div') => { const e = el(tag); if (tag === 'img') e.alt = ''; Object.assign(e.style, style); canvas.append(e); return e; };
  const p = place(baked, shape), whole = { inset: 0 };
  if (!baked) {
    if (!plain) return 0;
    const soft = add({}, 'img'); soft.className = 'soft'; soft.src = plain;
    add({ left: pc(p.left), top: 0, width: pc(p.width), aspectRatio: 16 / 9, maskImage: 'linear-gradient(to right, transparent, #000 35%), linear-gradient(to top, transparent, #000 35%)', maskComposite: 'intersect' }, 'img').src = plain;
    return 0;
  }
  // Det bakom den skarpa bilden ritas också smått här, så att ljusheten kan mätas
  const c = baked.client, w = 160, h = Math.round(w / shape), small = el('canvas'); small.width = w; small.height = h;
  const x = small.getContext('2d', { willReadFrequently: true });
  const on = (mode, opacity, act) => { x.globalCompositeOperation = mode === 'normal' ? 'source-over' : mode; x.globalAlpha = opacity; act(); };
  const filled = (g, stops) => { stops.forEach(([at, colour]) => g.addColorStop(limited(at, 0, 1), colour)); x.fillStyle = g; x.fillRect(0, 0, w, h); };
  const css = stops => stops.map(([at, colour]) => `${colour} ${pc(at)}`).join(', ');
  on('normal', 1, () => { x.fillStyle = '#121212'; x.fillRect(0, 0, w, h); });
  const t = c.edge_tint, tint = (hex, from, to, dir) => {
    const at = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(' '), stops = [[from, `rgb(${at} / ${t.opacity})`], [to, `rgb(${at} / 0)`]], x0 = dir === 'right' ? 0 : w;
    add({ ...whole, background: `linear-gradient(to ${dir}, ${css(stops)})` });
    on('normal', 1, () => filled(x.createLinearGradient(x0, 0, w - x0, 0), stops));
  };
  if (t && baked.edges?.left) tint(baked.edges.left, p.left + t.solid, p.left + t.reach, 'right');
  if (t && baked.edges?.right) tint(baked.edges.right, 1 - p.left - p.width + t.solid, 1 - p.left - p.width + t.reach, 'left');
  // Lagren följer med bilden dit den ligger
  const q = baked.picture, lw = p.width / q.width, lh = p.width * shape / (16 / 9) / q.height, lx = p.left - q.left * lw, ly = p.top - q.top * lh;
  for (const l of baked.layers) for (const [mode, opacity] of l.blend) {
    on(mode, opacity, () => x.drawImage(l.im, lx * w, ly * h, lw * w, lh * h));
    add({ left: pc(lx), top: pc(ly), width: pc(lw), height: pc(lh), mixBlendMode: mode, opacity }, 'img').src = l.src;
  }
  add({ left: pc(p.left), top: pc(p.top), width: pc(p.width), aspectRatio: 16 / 9, ...layoutMask(c.layouts?.detail?.mask) }, 'img').src = baked.image;
  const v = c.vignette, steps = vignetteSteps(v);
  if (Array.isArray(v?.centre) && steps.length > 1) {
    const stops = steps.map(([at, darkness]) => [at, `rgb(0 0 0 / ${darkness})`]), radius = v.radius * Math.hypot(1, 1 / shape);
    add({ ...whole, background: `radial-gradient(circle ${pc(radius).replace('%', 'cqw')} at ${v.centre.map(pc).join(' ')}, ${css(stops)})`, mixBlendMode: v.blend });
    on(v.blend, 1, () => filled(x.createRadialGradient(v.centre[0] * w, v.centre[1] * h, 0, v.centre[0] * w, v.centre[1] * h, radius * w), stops));
  }
  if (c.grain) add({ ...whole, background: `url(${grain(c.grain)})`, mixBlendMode: c.grain.blend, opacity: c.grain.opacity, backgroundSize: c.grain.tile * c.grain.size * canvas.clientWidth / 1920 + 'px' });
  const linear = n => (n /= 255) <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
  const d = x.getImageData(w * .045 | 0, h * .55 | 0, w * .36 | 0, h * .36 | 0).data, all = [];
  for (let i = 0; i < d.length; i += 4) all.push(.2126 * linear(d[i]) + .7152 * linear(d[i + 1]) + .0722 * linear(d[i + 2]));
  return all.sort((a, b) => a - b)[all.length * .8 | 0];
}

// ---------- att hämta ----------
const bakes = new Map();
/** Receptet och bilderna, inlästa. which = { id, tag } för den i Jellyfin, { path } för en annan. null om den inte kan maskas */
function bake(which) {
  const key = which.path || which.id + which.tag;
  if (!bakes.has(key)) {
    const made = (async () => {
      for (let n = 0; ; n++) {
        const r = which.path ? await post('api/preview', { path: which.path }) : await api(`api/mask/${which.id}?tag=${encodeURIComponent(which.tag)}`);
        if (!r.status) {
          await Promise.all([loadImage(r.image), ...r.layers.map(async l => { l.im = await loadImage(l.src); })]);
          return r;
        }
        if (r.status !== 'queued' || n > 20) return null;
        await new Promise(ok => setTimeout(ok, 1500));
      }
    })();
    bakes.set(key, made); made.then(r => r || bakes.delete(key), () => bakes.delete(key));
    if (bakes.size > 24) bakes.delete(bakes.keys().next().value);
  }
  return bakes.get(key);
}

/** Den stora bilden överst. show() ritar om det som ändrats, wait() tar bort allt och blinkar tills nästa bild är inläst.
 *  nextPicture och nextLogo: vad som händer vid klick på bilden och på logotypen, om det går att bläddra */
function makeStage({ nextPicture, nextLogo } = {}) {
  const node = el('div', 'stage'), front = el('div'), note = el('div', 'note'), blank = el('div', 'blank');
  const fullscreen = button('', () => stage.fullscreen(), { cls: 'full', before: 'full', label: 'Helskärm (F)' });
  // Musen får inte flytta fokus hit: Enter ska fortfarande betyda "Ta den" efter ett klick
  const turner = (cls, label, act) => { const b = button(label, act, { cls: 'turner ' + cls, after: 'right' }); b.onmousedown = e => e.preventDefault(); return b; };
  const pictures = turner('pictures', 'Nästa bild', () => nextPicture());
  pictures.hidden = true;
  note.hidden = true; blank.append(el('i'), el('i')); node.append(blank, front, fullscreen, pictures, note);
  node.addEventListener('click', e => { if (now?.pictures && !e.target.closest('button')) nextPicture(); });
  let now = null, turn = 0, behind = 0, canvas = null, drawn = null;
  const shape = () => (node.clientWidth || 1080) / (node.clientHeight || 520);
  function lay(baked, plain) {
    drawn = { baked, plain }; blank.hidden = true;
    const next = el('div', 'canvas in'), old = canvas; canvas = next;
    node.insertBefore(next, front);
    // Ett recept som inte går att rita får inte stoppa vyn: då visas bilden som den är
    try { behind = paintInto(next, baked, plain, shape()); }
    catch (e) { console.error(e); next.replaceChildren(); behind = paintInto(next, null, plain, shape()); }
    next.offsetWidth; next.classList.remove('in');
    if (old) setTimeout(() => old.remove(), 260);
    lettering();
  }
  function lettering() {
    const focused = front.contains(document.activeElement);
    front.replaceChildren(); pictures.hidden = !now?.pictures; node.classList.toggle('turns', !pictures.hidden);
    if (!now || !canvas) return;
    if (now.pictures) pictures.title = now.pictures;
    if (now.logo) {
      const box = logoBox(now.logo.src, now.logo.seen, now.logo.cropped), a = parseFloat(box.style.getPropertyValue('--a'));
      // Ytan är lika stor för alla logotyper, så att ett klick till på samma ställe ger nästa
      const at = el('div', 'logo'); box.style.width = `min(100%, ${.34 * a / shape() / .36 * 100}%)`; at.append(box);
      if (inverts(now.logo.seen, behind)) box.style.filter = 'invert(1)';
      if (now.logos) {
        const b = turner('logos-next', 'Nästa logotyp', () => nextLogo()); b.title = now.logos; at.append(b); at.classList.add('turns');
        at.addEventListener('click', e => { e.stopPropagation(); if (!e.target.closest('button')) nextLogo(); });
        if (focused) queueMicrotask(() => b.focus());
      }
      front.append(at);
    } else { const n = el('div', 'name', now.name); n.style.position = 'absolute'; front.append(n); }
    if (now.seasons?.length) {
      const box = el('div', 'posters');
      const some = now.seasons.filter(s => s.poster);
      some.slice(0, 5).forEach(s => { const d = el('div'), i = el('img'); i.alt = s.name; i.src = `poster/${s.id}?h=300&tag=${s.poster}`; d.append(i, el('span', null, s.name.replace(/^(säsong|season)\s*/i, 'S'))); box.append(d); });
      if (some.length > 5) box.append(el('span', null, '+' + (some.length - 5)));
      front.append(box);
    }
  }
  const stage = {
    node,
    /** { name, backdrop: { id, tag } | { path } | null, logo: { src, seen, cropped } | null, seasons, pictures, logos }
     *  pictures och logos: vilken som visas, '2 av 8', när det finns fler att bläddra bland */
    async show(next) {
      const same = now && JSON.stringify(now.backdrop) === JSON.stringify(next.backdrop); now = next;
      if (same) return lettering();
      const mine = ++turn, b = next.backdrop, plain = b && (b.path ? full(b.path, 'w1280') : `img/${b.id}/0?w=1280&tag=${b.tag}`);
      note.hidden = true;
      // En bild som redan är inläst visas direkt, annars syns den som den är medan masken görs
      let done = false;
      const wait = b && setTimeout(async () => {
        await loadImage(plain).catch(() => {});
        if (mine === turn && !done) { lay(null, plain); note.innerHTML = 'Maskar' + DOTS; note.hidden = false; }
      }, 180);
      const baked = b && await bake(b).catch(() => null);
      if (b && !baked) await loadImage(plain).catch(() => {});
      done = true; clearTimeout(wait);
      if (mine === turn) { note.hidden = true; lay(baked, plain); }
    },
    wait() {
      turn++; now = drawn = null; canvas = null; note.hidden = true; blank.hidden = false;
      node.querySelectorAll('.canvas').forEach(c => c.remove()); front.replaceChildren();
    },
    fullscreen() { if (document.fullscreenElement) document.exitFullscreen(); else node.requestFullscreen?.().catch(() => toast('Helskärm går inte här')); },
  };
  let size = '';
  new ResizeObserver(() => { const s = node.clientWidth + 'x' + node.clientHeight; if (size && s !== size && drawn) lay(drawn.baked, drawn.plain); size = s; }).observe(node);
  return stage;
}
/** Nu | Förslag */
function nowOrNew(labels, act) {
  const box = el('div', 'seg'), buttons = labels.map((t, i) => { const b = button(t, () => act(!!i)); box.append(b); return b; });
  box.set = on => buttons.forEach((b, i) => b.setAttribute('aria-pressed', !!i === on));
  return box;
}
