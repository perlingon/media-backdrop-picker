// Thumbs, under bilden i Förslag och under logotyperna på titelns egen sida: den som finns, den som görs av valen,
// och de enfärgade logotyperna som den och andra små bilder får
/** En bild blinkar tills den är inläst. Utan src står texten där i stället */
function fill(img, box, src, empty, text, failedText) {
  if (img.dataset.src === (src || '')) return;
  img.dataset.src = src || ''; img.hidden = true; empty.hidden = !!src; empty.textContent = text; box.classList.toggle('loading', !!src);
  img.onload = () => { img.hidden = false; box.classList.remove('loading'); };
  img.onerror = () => { box.classList.remove('loading'); empty.hidden = false; empty.textContent = failedText; };
  if (src) img.src = src; else img.removeAttribute('src');
}
/** Svaret från /thumb, och en gång till när de som finns att hämta har letats fram. gone(): visas något annat nu? */
async function loadThumbs(id, gone, show) {
  const t = await api(`api/title/${id}/thumb`).catch(() => null);
  if (!t || gone()) return;
  show(t);
  const { found } = await api(`api/title/${id}/thumb/found`).catch(() => ({ found: [] }));
  if (!gone()) show({ ...t, found });
}
/** Den titeln får om man inte väljer: som under Inställningar, men blir den utan thumb tas den bästa som hittats */
const thumbDefault = t => t?.url && t.gets === 'found' ? { url: t.url } : t?.gets === 'kept' && !t.kept && t.found?.length ? { url: t.found[0].url } : t?.gets;
/** pick('made', 'kept' eller { url } för en som hittats) vid ett klick. Den första rutan har den som finns och de som hittats: ett klick till ger nästa */
function thumbPicks(pick) {
  const node = el('div', 'thumbs'), choice = (text, act) => {
    const b = el('button', 'tpick'), img = el('img'), empty = el('span', 'none'), box = el('span', 'tbox'), label = el('span', 'info', text); b.type = 'button'; img.alt = '';
    // Enter ska spara även efter ett klick här
    box.append(img, empty); b.append(box, label); b.onmousedown = e => e.preventDefault(); b.onclick = act;
    return Object.assign(b, { img, empty, box, label });
  };
  let slots = [], at = 0, chosen;
  const slot = () => slots[at]?.what || 'kept';
  const kept = choice('Thumb nu', () => { if (chosen !== 'made' && slots.length > 1) at = (at + 1) % slots.length; pick(slot()); }), made = choice('Genererad thumb', () => pick('made'));
  const pair = el('div', 'tpick'), halves = el('div', 'tbox tones'), tones = ['dark', 'light'].map(k => { const h = el('span', k), i = el('img'); i.alt = k === 'dark' ? 'Ljus logotyp på mörkt' : 'Mörk logotyp på ljust'; h.append(i); halves.append(h); return i; });
  const noTones = el('span', 'none'); halves.append(noTones); pair.append(halves, el('span', 'info', 'Enfärgade logotyper')); node.append(kept, made, pair);
  let soon = null;
  function toneless(text) { halves.classList.add('bare'); tones.forEach(i => { i.dataset.src = ''; i.hidden = true; }); halves.classList.remove('loading'); noTones.textContent = text; noTones.hidden = false; }
  return {
    node,
    /** Den andra av de två rutorna */
    other: () => chosen === 'made' ? slot() : 'made',
    /** thumbs: svaret från /thumb, null tills det kommit. what: den valda. logo: en nyckel, 'current', null = ingen, undefined = inte hämtad än.
     *  turn: höjs när bilderna i Jellyfin har ändrats */
    show({ id, thumbs, what, logo, backdrop, turn }) {
      chosen = what;
      kept.setAttribute('aria-pressed', !!what && what !== 'made'); made.setAttribute('aria-pressed', what === 'made'); made.disabled = !thumbs || !logo;
      clearTimeout(soon);
      if (!thumbs) { kept.disabled = true; return; }
      const found = thumbs.found || [];
      slots = [...thumbs.kept ? [{ what: 'kept', text: thumbs.ours ? 'Tidigare thumb' : 'Thumb nu', src: `api/title/${id}/thumb/kept?v=${turn}` }] : [],
        // Den som är sparad finns kvar även om den inte hittas längre
        ...thumbs.url && !found.some(f => f.url === thumbs.url) ? [{ what: { url: thumbs.url }, text: 'Vald thumb', src: thumbs.url }] : [],
        ...found.map(f => ({ what: { url: f.url }, text: 'Thumb från ' + f.provider, src: f.thumb }))];
      const is = slots.findIndex(s => what?.url ? s.what.url === what.url : s.what === what);
      at = is >= 0 ? is : at < slots.length ? at : 0;
      const s = slots[at]; kept.disabled = !s; kept.label.textContent = s?.text || 'Thumb nu'; kept.title = slots.length > 1 ? `${at + 1} av ${slots.length}, klicka för nästa` : '';
      if (s) fill(kept.img, kept.box, s.src, kept.empty, '', 'Kunde inte hämtas');
      else if (thumbs.found) fill(kept.img, kept.box, null, kept.empty, 'Ingen thumb hittades', '');
      if (logo === null) { fill(made.img, made.box, null, made.empty, 'Behöver en logotyp', ''); toneless('Ingen logotyp'); }
      // Ritas om först när man stannat vid en bild och en logotyp
      soon = setTimeout(() => {
        if (!logo) return;
        fill(made.img, made.box, `api/title/${id}/thumb/made?logo=${logo}&v=${turn}${backdrop ? '&backdrop=' + encodeURIComponent(backdrop) : ''}`, made.empty, '', 'Kunde inte göras');
        const base = `api/logos/${id}/tone/${logo}/`;
        halves.classList.remove('bare'); noTones.hidden = true; noTones.textContent = 'Går inte att göra enfärgad';
        tones.forEach((i, n) => { const src = `${base}${['dark', 'light'][n]}?v=${turn}`; if (i.dataset.src === src) { if (i.failed) { halves.classList.add('bare'); noTones.hidden = false; } return; } i.dataset.src = src; i.failed = false; i.hidden = true; halves.classList.add('loading');
          i.onload = () => { i.hidden = false; halves.classList.remove('loading'); }; i.onerror = () => { i.failed = true; halves.classList.remove('loading'); halves.classList.add('bare'); noTones.hidden = false; }; i.src = src; });
      }, 350);
    },
    clear() {
      clearTimeout(soon); slots = []; at = 0; halves.classList.remove('bare');
      [kept, made].forEach(b => { b.img.dataset.src = '-'; b.img.hidden = b.empty.hidden = true; b.box.classList.add('loading'); });
      tones.forEach(i => { i.dataset.src = ''; i.hidden = true; }); noTones.hidden = true; halves.classList.add('loading');
    },
    leave() { clearTimeout(soon); },
  };
}
