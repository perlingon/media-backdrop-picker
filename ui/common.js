// Det som alla sidor delar: hjälpfunktioner, titlarna, flikarna och Skanna
const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const nr = n => n.toLocaleString('sv-SE');
const DOTS = '<span class="dots"><span>.</span><span>.</span><span>.</span></span>';
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', right: '<path d="m9 6 6 6-6 6"/>', left: '<path d="m15 6-6 6 6 6"/>',
  undo: '<path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4"/>', up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', scan: '<path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  pin: '<path d="M9 4h6l-1 6 3 3v2H7v-2l3-3zM12 15v5"/>', full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
};
function icon(name, size = 18) {
  const s = el('span', 'icon');
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="display:block" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return s;
}
/** En knapp: text, en ikon före eller efter, och vad som händer */
function button(text, act, { cls = '', before, after, label } = {}) {
  const b = el('button', cls); b.type = 'button';
  if (before) b.append(icon(before)); if (text) b.append(el('span', null, text)); if (after) b.append(icon(after));
  if (label) b.title = b.ariaLabel = label;
  b.onclick = act;
  return b;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2800); }
/** Håller något på samma höjd i fönstret när sidan runt om har ändrats */
const hold = (node, top) => scrollBy({ top: node.getBoundingClientRect().top - top, behavior: 'instant' });
const toTop = node => node.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
const failed = e => toast('Fel: ' + e.message);
async function api(url, opts = {}) {
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts }), j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || r.status), { status: r.status });
  return j;
}
const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body || {}) });
const kindOf = t => t.type === 'Series' ? 'Serie' : 'Film';

// ---------- titlarna ----------
const STATES = { new: 'Nytt förslag', help: 'Behöver dig', done: 'Klar', wait: 'Väntar' };
let titles = [], scan = { running: false }, loaded = false;
const titleOf = id => titles.find(t => t.id === id);
/** Det som väntar i Förslag: det senast tillagda först, det som hoppats över sist */
const waiting = () => titles.filter(t => t.state === 'new').sort((a, b) => (a.later || 0) - (b.later || 0) || String(b.added || '').localeCompare(String(a.added || '')) || a.name.localeCompare(b.name, 'sv'));
async function loadTitles(fresh) {
  const r = await api('api/titles' + (fresh ? '?refresh' : ''));
  titles = r.titles; scan = r.scan; loaded = true;
  showCount(); showScan(); page?.titles?.();
}
function showCount() { const n = titles.filter(t => t.state === 'new').length, e = $('#waiting'); e.textContent = nr(n); e.hidden = !n; }
function stateOf(t) {
  const s = el('span', 'state'); s.append(el('i', 'dot ' + (t.busy ? 'busy' : t.state)), t.busy ? 'Uppdateras' : STATES[t.state]);
  return s;
}
function thumb(t) {
  const i = el('img', 'thumb'); i.alt = ''; i.loading = 'lazy';
  if (t.tag) i.src = `img/${t.id}/0?w=200&tag=${t.tag}`; else i.style.visibility = 'hidden';
  return i;
}

// ---------- Skanna ----------
const PHASES = { backdrops: 'Backdrops', logos: 'Logotyper', bakes: 'Enfärgade logotyper', masks: 'Masker', thumbs: 'Thumbs' };
function ago(at) {
  const day = t => new Date(t).setHours(0, 0, 0, 0), days = Math.round((day(Date.now()) - day(at)) / 864e5);
  return days <= 0 ? 'i dag' : days === 1 ? 'i går' : new Date(at).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' });
}
function showScan() {
  const info = $('#scaninfo'), b = $('#scanbtn');
  info.classList.toggle('running', scan.running); info.classList.toggle('warn', !scan.running && !!scan.error); info.title = scan.error || '';
  if (scan.running) {
    const m = el('i', 'meter'), i = el('i'); i.style.width = (scan.total ? scan.done / scan.total * 100 : 0) + '%'; m.append(i);
    info.replaceChildren(scan.stopped ? 'Stoppar…' : `${PHASES[scan.phase]} ${scan.total ? `${nr(scan.done)} av ${nr(scan.total)}` : '…'}`, m);
  } else info.textContent = scan.error ? 'Skanningen misslyckades' : scan.last ? 'Skannad ' + ago(scan.last) : '';
  b.replaceChildren(...scan.running ? ['Stoppa'] : [icon('scan', 16), 'Skanna']); b.disabled = !!(scan.running && scan.stopped);
}
let scanTimer = null;
function followScan() {
  clearTimeout(scanTimer);
  if (scan.running) scanTimer = setTimeout(() => loadTitles().catch(() => {}).then(followScan), 3000);
}
async function toggleScan() {
  try { scan = await api('api/scan', { method: scan.running ? 'DELETE' : 'POST' }); showScan(); followScan(); } catch (e) { failed(e); }
}

// ---------- sidorna: #/ , #/forslag, #/installningar och #/titel/<id> ----------
/** Sidan som visas: { tab, titles() när titlarna uppdaterats, key(e) för tangenter, leave() när den lämnas } */
let page = null, cameFrom = '#/';
function route() {
  const at = location.hash || '#/', id = at.match(/^#\/titel\/([0-9a-f]+)$/)?.[1];
  page?.leave?.(); page = null;
  if (!id) cameFrom = at;
  const view = $('#view'); view.replaceChildren(); scrollTo(0, 0);
  page = id ? detailPage(view, id) : at === '#/forslag' ? suggestPage(view) : at === '#/installningar' ? settingsPage(view) : overviewPage(view);
  const tab = id ? (cameFrom === '#/forslag' ? 'suggest' : 'overview') : page.tab;
  document.querySelectorAll('header nav a').forEach(a => a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
}
const openTitle = id => { location.hash = '#/titel/' + id; };
/** Fick knappen fokus med tangenterna? Efter ett klick på en knapp betyder Enter ändå "spara" i Förslag och på titelns sida */
let byKey = false;
addEventListener('focusin', e => { byKey = !!e.target.matches?.(':focus-visible'); });
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (page?.key?.(e)) e.preventDefault();
});
function start() {
  const width = new URLSearchParams(location.search).get('width');       // --max-width-page, från pluginens sida
  if (/^\d+(\.\d+)?$/.test(width || '')) document.documentElement.style.setProperty('--page', width + 'px');
  $('#scanbtn').onclick = toggleScan;
  addEventListener('hashchange', route);
  route();
  loadTitles().then(followScan).catch(e => { $('#view').replaceChildren(el('div', 'empty', 'Kunde inte hämta titlarna: ' + e.message)); });
}
