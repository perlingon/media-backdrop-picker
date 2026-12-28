// Thumbs, nere till höger på bilden i Förslag och under logotyperna på titelns egen sida: den som finns, den som görs av valen,
// och de enfärgade logotyperna som den och andra små bilder får
/** En bild blinkar tills den är inläst. Utan src står texten där i stället */
function fill(img, box, src, empty, text, failedText) {
  if (img.dataset.src === (src || '')) return;
  img.dataset.src = src || ''; img.hidden = true; empty.hidden = !!src; empty.textContent = text; box.classList.toggle('loading', !!src);
  img.onload = () => { img.hidden = false; box.classList.remove('loading'); };
  img.onerror = () => { box.classList.remove('loading'); empty.hidden = false; empty.textContent = failedText; };
  if (src) img.src = src; else img.removeAttribute('src');
}
/** pick('kept' eller 'made') vid ett klick */
function thumbPicks(pick) {
  const node = el('div', 'thumbs'), choice = (what, text) => {
    const b = el('button', 'tpick'), img = el('img'), empty = el('span', 'none'), box = el('span', 'tbox'), label = el('span', 'info', text); b.type = 'button'; img.alt = '';
    // Enter ska spara även efter ett klick här
    box.append(img, empty); b.append(box, label); b.onmousedown = e => e.preventDefault(); b.onclick = () => pick(what);
    return Object.assign(b, { img, empty, box, label });
  };
  const kept = choice('kept', 'Thumb nu'), made = choice('made', 'Genererad thumb');
  const pair = el('div', 'tpick'), halves = el('div', 'tbox tones'), tones = ['dark', 'light'].map(k => { const h = el('span', k), i = el('img'); i.alt = k === 'dark' ? 'Ljus logotyp på mörkt' : 'Mörk logotyp på ljust'; h.append(i); halves.append(h); return i; });
  const noTones = el('span', 'none'); halves.append(noTones); pair.append(halves, el('span', 'info', 'Enfärgade logotyper')); node.append(kept, made, pair);
  let soon = null;
  function toneless(text) { tones.forEach(i => { i.dataset.src = ''; i.hidden = true; }); halves.classList.remove('loading'); noTones.textContent = text; noTones.hidden = false; }
  return {
    node,
    /** thumbs: svaret från /thumb, null tills det kommit. what: den valda. logo: en nyckel, 'current', null = ingen, undefined = inte hämtad än.
     *  turn: höjs när bilderna i Jellyfin har ändrats */
    show({ id, thumbs, what, logo, backdrop, turn }) {
      [[kept, 'kept'], [made, 'made']].forEach(([b, k]) => { b.setAttribute('aria-pressed', what === k); b.disabled = !thumbs || (k === 'made' && !logo); });
      clearTimeout(soon);
      if (!thumbs) return;
      kept.label.textContent = thumbs.ours ? 'Tidigare thumb' : 'Thumb nu';
      fill(kept.img, kept.box, thumbs.kept ? `api/title/${id}/thumb/kept?v=${turn}` : null, kept.empty, 'Ingen thumb', 'Kunde inte hämtas');
      if (logo === null) { fill(made.img, made.box, null, made.empty, 'Behöver en logotyp', ''); toneless('Ingen logotyp'); }
      // Ritas om först när man stannat vid en bild och en logotyp
      soon = setTimeout(() => {
        if (!logo) return;
        fill(made.img, made.box, `api/title/${id}/thumb/made?logo=${logo}&v=${turn}${backdrop ? '&backdrop=' + encodeURIComponent(backdrop) : ''}`, made.empty, '', 'Kunde inte göras');
        const base = `api/logos/${id}/tone/${logo}/`;
        noTones.hidden = true; noTones.textContent = 'Går inte att göra enfärgad';
        tones.forEach((i, n) => { const src = `${base}${['dark', 'light'][n]}?v=${turn}`; if (i.dataset.src === src) { noTones.hidden = !i.failed; return; } i.dataset.src = src; i.failed = false; i.hidden = true; halves.classList.add('loading');
          i.onload = () => { i.hidden = false; halves.classList.remove('loading'); }; i.onerror = () => { i.failed = true; halves.classList.remove('loading'); noTones.hidden = false; }; i.src = src; });
      }, 350);
    },
    clear() {
      clearTimeout(soon);
      [kept, made].forEach(b => { b.img.dataset.src = '-'; b.img.hidden = b.empty.hidden = true; b.box.classList.add('loading'); });
      tones.forEach(i => { i.dataset.src = ''; i.hidden = true; }); noTones.hidden = true; halves.classList.add('loading');
    },
    leave() { clearTimeout(soon); },
  };
}
