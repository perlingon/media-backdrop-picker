// Översikt: sök en titel, och tabellen med allt som finns
const BACKDROP = { done: 'Klar', pending: 'Väntar', none: 'Ingen textlös', noid: 'Saknar TMDB-id' };
const LOGO = { change: 'Nytt förslag', new: 'Nytt förslag', same: 'Klar', taken: 'Vald', none: 'Ingen duger' };
const COLUMNS = [['name', 'Titel'], ['year', 'År'], ['type', 'Typ'], ['backdrop', 'Backdrop'], ['logo', 'Logotyp'], ['state', 'Status']];
const FILTERS = { '': 'Alla', new: 'Nya förslag', help: 'Behöver dig', done: 'Klara', wait: 'Väntar' }, KINDS = { Movie: 'Filmer', Series: 'Serier' };
// Finns kvar när man kommer tillbaka från en titel
const table = { filter: '', kind: '', sort: 'name', down: false, scroll: 0 };

function overviewPage(view) {
  const search = el('div', 'search'), input = el('input'), hits = el('div', 'hits'), chips = el('div', 'chips'), list = el('div', 'table');
  let found = [], at = 0, first = true;
  Object.assign(input, { type: 'search', placeholder: 'Sök film eller serie', ariaLabel: 'Sök film eller serie', autocomplete: 'off' });
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'false'); hits.setAttribute('role', 'listbox'); hits.hidden = true;
  search.append(icon('search', 22), input, hits); view.append(search, chips, list);

  const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function suggest() {
    const q = plain(input.value.trim());
    // De som börjar så först, sedan de där ett ord gör det
    const rank = t => { const n = plain(t.name); return n.startsWith(q) ? 0 : n.includes(' ' + q) ? 1 : n.includes(q) ? 2 : 9; };
    found = q ? titles.map(t => [rank(t), t]).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, 'sv')).slice(0, 8).map(([, t]) => t) : [];
    at = Math.min(at, Math.max(found.length - 1, 0)); hits.hidden = !q; input.setAttribute('aria-expanded', !!q);
    hits.replaceChildren(...found.map((t, i) => {
      const b = el('button', 'hit'), text = el('span'); b.type = 'button'; b.tabIndex = -1; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', i === at);
      text.append(el('b', null, t.name), el('span', 'tag', [t.year, kindOf(t)].filter(Boolean).join(' · '))); b.append(thumb(t), text, stateOf(t));
      b.onmousedown = e => e.preventDefault(); b.onclick = () => openTitle(t.id);
      return b;
    }));
    if (q && !found.length) hits.append(el('div', 'empty', 'Ingen titel heter så.'));
  }
  input.oninput = () => { at = 0; suggest(); };
  input.onfocus = suggest; input.onblur = () => { hits.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  input.onkeydown = e => {
    if (e.key === 'Escape') { input.value = ''; suggest(); }
    else if (e.key === 'Enter' && found[at]) openTitle(found[at].id);
    else if (['ArrowDown', 'ArrowUp'].includes(e.key) && found.length) { at = (at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length; suggest(); }
    else return;
    e.preventDefault();
  };

  function render() {
    const ofKind = titles.filter(t => !table.kind || t.type === table.kind), ofState = titles.filter(t => !table.filter || t.state === table.filter);
    const chip = (text, n, on, act) => { const b = button(text, act); b.append(el('em', null, nr(n))); b.setAttribute('aria-pressed', on); return b; };
    chips.replaceChildren(
      ...Object.entries(FILTERS).map(([k, t]) => chip(t, ofKind.filter(i => !k || i.state === k).length, table.filter === k, () => { table.filter = k; render(); })), el('i'),
      ...Object.entries(KINDS).map(([k, t]) => chip(t, ofState.filter(i => i.type === k).length, table.kind === k, () => { table.kind = table.kind === k ? '' : k; render(); })));
    const cell = { name: t => t.name, year: t => t.year || 0, type: kindOf, backdrop: t => BACKDROP[t.backdrop], logo: t => LOGO[t.logo] || 'Väntar', state: t => STATES[t.state] }, by = cell[table.sort];
    const rows = ofState.filter(t => !table.kind || t.type === table.kind).sort((a, b) => {
      const x = by(a), y = by(b), d = typeof x === 'number' ? x - y : x.localeCompare(y, 'sv');
      return (table.down ? -d : d) || a.name.localeCompare(b.name, 'sv');
    });
    const headRow = el('div', 'tr th');
    for (const [k, t] of COLUMNS) {
      const s = el('span'), on = table.sort === k; if (on) s.setAttribute('aria-sort', table.down ? 'descending' : 'ascending');
      s.append(button(t, () => { table.down = on && !table.down; table.sort = k; render(); })); if (on) s.firstChild.append(icon(table.down ? 'up' : 'down', 13)); headRow.append(s);
    }
    list.replaceChildren(headRow, ...rows.map(t => {
      const r = el('button', 'tr'), name = el('span', 'name'); r.type = 'button'; name.append(thumb(t), el('b', null, t.name));
      if (t.override) { const p = icon('pin', 14); p.title = 'Backdropen är ett eget val'; name.append(p); }
      const part = (text, warn) => el('span', warn ? 'warn' : 'muted', text);
      r.append(name, part(t.year || ''), part(kindOf(t)), part(cell.backdrop(t), ['none', 'noid'].includes(t.backdrop)), part(cell.logo(t) + (t.unsure ? ', osäkert' : ''), t.logo === 'none'), stateOf(t));
      r.onclick = () => openTitle(t.id);
      return r;
    }));
    if (!rows.length) list.append(el('div', 'empty', !loaded ? 'Hämtar titlarna…' : titles.length ? 'Inga titlar passar.' : 'Biblioteket är tomt.'));
    if (first && loaded) { first = false; scrollTo(0, table.scroll); }
  }
  render();
  const moved = () => { if (!first) table.scroll = scrollY; };
  addEventListener('scroll', moved, { passive: true });
  let last = JSON.stringify(titles);
  return { tab: 'overview', leave() { removeEventListener('scroll', moved); },
    titles() { const now = JSON.stringify(titles); if (first || now !== last) { last = now; render(); } } };
}
