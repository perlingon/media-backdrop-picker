// Förslag: en titel i taget. "Ta den" sparar och går vidare direkt, det som sparas gör det i bakgrunden
const prepared = new Map();
/** Allt en titel behöver, hämtat i förväg så att nästa visas på en gång */
function prepare(t) {
  if (!prepared.has(t.id)) {
    const made = (async () => {
      const [logos, seasons] = await Promise.all([api('api/logos/' + t.id), t.type === 'Series' ? api(`api/item/${t.id}/seasons`).catch(() => []) : []]);
      const list = logos.candidates.filter(c => !c.reject);
      // Bara den första: beskärningen kan ta tid medan en skanning pågår, och webbläsaren hämtar bara några bilder åt gången
      list.slice(0, 1).forEach(c => { new Image().src = cropUrl(t.id, c); });
      if (t.tag) bake({ id: t.id, tag: t.tag }).catch(() => {});
      return { logos, list, seasons };
    })();
    prepared.set(t.id, made); made.catch(() => prepared.delete(t.id));
  }
  return prepared.get(t.id);
}
const taken = [];                            // det som tagits den här gången, för Ångra
let saves = Promise.resolve();               // en i taget, i ordning

function suggestPage(view) {
  let title = null, data = null, at = 0, showNew = true, gone = false, shown = 0;
  const stage = makeStage(), seg = nowOrNew(['Nu', 'Förslag'], on => { showNew = on; preview(); });
  const count = el('span', 'muted'), undo = button('Ångra', undoLast, { cls: 'plain', before: 'undo' });
  const head = el('h1'), sub = el('div', 'muted'), which = el('small'), label = el('span', null, 'Logotyp');
  const prev = button('', () => turn(-1), { before: 'left', label: 'Föregående logotyp' }), next = button('', () => turn(1), { before: 'right', label: 'Nästa logotyp' });
  const later = button('Senare', putOff, { cls: 'big' }), take = button('Ta den', takeIt, { cls: 'big primary', before: 'check' });
  const top = el('div', 'top'), name = el('div'), under = el('div', 'under'), bar = el('div', 'bar'), swap = el('div', 'swap'), keys = el('div', 'keys'), all = el('div'), finished = el('div', 'finished');
  undo.classList.add('push'); later.classList.add('push');
  top.append(count, undo); label.append(which); swap.append(prev, label, next); bar.append(swap, later, take); stage.node.append(seg);
  name.append(head, sub); under.append(name, button('Öppna alla bilder', () => openTitle(title.id), { cls: 'plain', after: 'right' }));
  for (const [k, t] of [['↵', 'Ta den'], ['← →', 'Byt logotyp'], ['S', 'Senare'], ['Z', 'Ångra'], ['N', 'Nu eller förslag'], ['F', 'Helskärm']]) { const s = el('span'); s.append(el('kbd', null, k), t); keys.append(s); }
  all.append(stage.node, under, bar, keys); view.append(top, all, finished);
  all.hidden = true;

  function preview() {
    if (!data) return;
    const c = data.list[at], now = currentLogo(title.id, data.logos);
    seg.set(showNew); which.textContent = `${at + 1} av ${data.list.length}`;
    prev.disabled = next.disabled = data.list.length < 2;
    stage.show({ name: title.name, seasons: data.seasons, backdrop: title.tag ? { id: title.id, tag: title.tag } : null, logo: showNew ? c && { src: cropUrl(title.id, c), seen: c.seen, cropped: true } : now });
  }
  async function open() {
    const list = waiting(); title = list[0] || null; data = null; undo.disabled = !taken.length;
    count.textContent = title ? `${nr(list.length)} kvar` : '';
    all.hidden = !title; finished.hidden = !!title;
    if (!title) { finished.textContent = loaded ? 'Inga fler förslag just nu.' : 'Hämtar…'; return; }
    const mine = ++shown; at = 0; showNew = true;
    head.textContent = title.name; sub.textContent = [title.year, kindOf(title), title.unsure ? 'osäkert förslag' : null].filter(Boolean).join(' · '); take.disabled = prev.disabled = next.disabled = true; which.textContent = '…'; stage.wait();
    try {
      const got = await prepare(title);
      if (gone || mine !== shown) return;
      data = got; take.disabled = !data.list.length; preview();
      list.slice(1, 3).forEach(t => prepare(t).catch(() => {}));
    } catch (e) { if (!gone && mine === shown) { failed(e); stage.show({ name: title.name, backdrop: title.tag ? { id: title.id, tag: title.tag } : null, logo: null }); } }
  }
  function turn(step) { if (!data?.list.length) return; at = (at + step + data.list.length) % data.list.length; showNew = true; preview(); }
  function takeIt() {
    if (!data?.list[at]) return;
    const t = title, logo = data.list[at].key;
    t.state = 'done'; taken.push(t.id); showCount(); open();
    saves = saves.then(() => post(`api/title/${t.id}/take`, { logo })).catch(e => {
      t.state = 'new'; taken.splice(taken.indexOf(t.id), 1); toast(`${t.name} sparades inte: ${e.message}`); showCount(); if (!gone && !title) open();
    });
  }
  function putOff() {
    if (!title) return;
    const t = title; t.later = Date.now(); open();
    post(`api/title/${t.id}/later`).catch(failed);
  }
  function undoLast() {
    const id = taken.pop(), t = id && titleOf(id);
    if (!t) return;
    undo.disabled = true;
    saves = saves.then(() => post(`api/title/${id}/undo`)).then(() => {
      prepared.delete(id); t.state = 'new'; t.later = -Date.now();                               // först igen
      showCount(); toast(`${t.name}: den gamla logotypen är tillbaka`); if (!gone) open();
    }).catch(e => { taken.push(id); undo.disabled = false; failed(e); });
  }
  open();
  return {
    tab: 'suggest',
    // Titeln man tittar på får stå kvar när listan uppdateras
    titles() { if (!title || titleOf(title.id)?.state !== 'new') open(); else { title = titleOf(title.id); count.textContent = `${nr(waiting().length)} kvar`; } },
    leave() { gone = true; },
    key(e) {
      const onButton = e.key === 'Enter' && e.target.closest('button, a');
      const act = { Enter: takeIt, ArrowLeft: () => turn(-1), ArrowRight: () => turn(1), s: putOff, z: undoLast, f: () => stage.fullscreen(), n: () => { showNew = !showNew; preview(); } }[e.key];
      if (!act || onButton || e.repeat && e.key === 'Enter') return false;
      act(); return true;
    },
  };
}
