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
/** Bilderna att bläddra bland: den som ligger i Jellyfin (null) och sedan de textlösa som rankas högst, lika många som detaljsidan visar först */
async function pictures(t) {
  const d = await api(`api/item/${t.id}?quick`), now = d.current[0] || d.override;
  return { list: [null, ...d.backdrops.filter(b => b.lang === null && b.path !== now).slice(0, now ? 7 : 8).map(b => b.path)], done: !d.pending.includes('dubbletter') };
}
const prepPictures = new Map();
function picturesOf(t) {
  if (!prepPictures.has(t.id)) { const made = pictures(t); prepPictures.set(t.id, made); made.then(p => p.done || prepPictures.delete(t.id), () => prepPictures.delete(t.id)); }
  return prepPictures.get(t.id);
}
/** När bilderna är inlagda i Jellyfin. Svarar med hur det gick */
async function settled(id) {
  for (let n = 0; n < 120; n++) {
    const s = await api(`api/item/${id}/busy`);
    if (!s.busy) return s.last;
    await new Promise(ok => setTimeout(ok, 1000));
  }
}
/** Bilden har bytts: resten av sidan ska visa den nya */
async function newTag(id) {
  const fresh = (await api('api/titles')).titles.find(t => t.id === id), t = titleOf(id);
  if (fresh && t) t.tag = fresh.tag;
}
const taken = [];                            // det som tagits den här gången, för Ångra
let saves = Promise.resolve();               // en i taget, i ordning

function suggestPage(view) {
  let title = null, data = null, at = 0, pics = [null], pic = 0, showNew = true, gone = false, shown = 0;
  const stage = makeStage({ nextPicture: () => turnPicture(1), nextLogo: () => turn(1) }), seg = nowOrNew(['Nu', 'Förslag'], on => { showNew = on; preview(); });
  const count = el('span', 'muted'), undo = button('Ångra', undoLast, { cls: 'plain', before: 'undo' });
  const head = el('h1'), sub = el('div', 'muted'), which = el('small'), label = el('span', null, 'Logotyp');
  const prev = button('', () => turn(-1), { before: 'left', label: 'Föregående logotyp' }), next = button('', () => turn(1), { before: 'right', label: 'Nästa logotyp' });
  const later = button('Senare', putOff, { cls: 'big' }), take = button('Ta den', takeIt, { cls: 'big primary', before: 'check' });
  const top = el('div', 'top'), name = el('div'), under = el('div', 'under'), bar = el('div', 'bar'), swap = el('div', 'swap'), keys = el('div', 'keys'), all = el('div'), finished = el('div', 'finished');
  undo.classList.add('push'); later.classList.add('push');
  top.append(count, undo); label.append(which); swap.append(prev, label, next); bar.append(swap, later, take); stage.node.append(seg);
  name.append(head, sub); under.append(name, button('Öppna alla bilder', () => openTitle(title.id), { cls: 'plain', after: 'right' }));
  for (const [k, t] of [['↵', 'Ta den'], ['↑ ↓', 'Byt bild'], ['← →', 'Byt logotyp'], ['S', 'Senare'], ['Z', 'Ångra'], ['N', 'Nu eller förslag'], ['F', 'Helskärm']]) { const s = el('span'); s.append(el('kbd', null, k), t); keys.append(s); }
  all.append(stage.node, under, bar, keys); view.append(top, all, finished);
  all.hidden = true;

  function preview() {
    if (!data) return;
    const c = data.list[at], now = currentLogo(title.id, data.logos);
    seg.set(showNew); which.textContent = `${at + 1} av ${data.list.length}`;
    prev.disabled = next.disabled = data.list.length < 2;
    stage.show({ name: title.name, seasons: data.seasons, backdrop: showNew && pics[pic] ? { path: pics[pic] } : title.tag ? { id: title.id, tag: title.tag } : null,
      pictures: pics.length > 1 ? `${pic + 1} av ${pics.length}` : null, logos: data.list.length > 1 ? which.textContent : null, logo: showNew ? c && { src: cropUrl(title.id, c), seen: c.seen, cropped: true } : now });
  }
  async function open() {
    const list = waiting(); title = list[0] || null; data = null; undo.disabled = !taken.length;
    count.textContent = title ? `${nr(list.length)} kvar` : '';
    all.hidden = !title; finished.hidden = !!title;
    if (!title) { finished.textContent = loaded ? 'Inga fler förslag just nu.' : 'Hämtar…'; return; }
    const mine = ++shown; at = 0; pics = [null]; pic = 0; showNew = true;
    head.textContent = title.name; sub.textContent = [title.year, kindOf(title), title.unsure ? 'osäkert förslag' : null].filter(Boolean).join(' · '); take.disabled = prev.disabled = next.disabled = true; which.textContent = '…'; stage.wait();
    try {
      const got = await prepare(title);
      if (gone || mine !== shown) return;
      data = got; take.disabled = !data.list.length; preview();
      list.slice(1, 3).forEach(t => prepare(t).catch(() => {}));
      findPictures(mine).then(() => { if (!gone && mine === shown && list[1]) picturesOf(list[1]).catch(() => {}); });
    } catch (e) { if (!gone && mine === shown) { failed(e); stage.show({ name: title.name, backdrop: title.tag ? { id: title.id, tag: title.tag } : null, logo: null }); } }
  }
  /** Bilderna får komma lite senare. Är dubbletterna inte bortsorterade än hämtas de igen, så länge man inte har börjat bläddra */
  async function findPictures(mine) {
    for (let n = 0; n < 6; n++) {
      const got = await picturesOf(title).catch(() => null);
      if (gone || mine !== shown || pic) return;
      if (got) { pics = got.list; preview(); }
      if (got?.done) return;
      await new Promise(ok => setTimeout(ok, 4000));
      if (gone || mine !== shown || pic) return;
    }
  }
  function turnPicture(step) {
    if (!data || pics.length < 2) return;
    pic = (pic + step + pics.length) % pics.length; showNew = true; preview();
    // Nästa görs i ordning medan man tittar på den här
    const mine = shown, here = pic, after = pics[(pic + step + pics.length) % pics.length];
    if (after) Promise.resolve(pics[pic] && bake({ path: pics[pic] })).catch(() => {}).then(() => { if (!gone && mine === shown && here === pic) bake({ path: after }).catch(() => {}); });
  }
  function turn(step) { if (!data?.list.length) return; at = (at + step + data.list.length) % data.list.length; showNew = true; preview(); }
  function takeIt() {
    if (!data?.list[at]) return;
    const t = title, logo = data.list[at].key, backdrop = pics[pic] || undefined;
    t.state = 'done'; taken.push(t.id); showCount(); open();
    saves = saves.then(() => post(`api/title/${t.id}/take`, { logo, backdrop })).then(() => {
      if (!backdrop) return;
      prepPictures.delete(t.id);
      settled(t.id).then(last => { if (last?.status === 'error') toast(`${t.name}: bilden sparades inte: ${last.error}`); return newTag(t.id); }).catch(() => {});
    }).catch(e => {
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
    // En bild som just har valts läggs in i Jellyfin först, sedan kan den tas bort igen
    saves = saves.then(() => settled(id)).then(() => post(`api/title/${id}/undo`)).then(() => settled(id)).then(() => newTag(id)).then(() => {
      prepared.delete(id); prepPictures.delete(id); t.state = 'new'; t.later = -Date.now();                               // först igen
      showCount(); toast(`${t.name}: allt är som förut`); if (!gone) open();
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
      const act = { Enter: takeIt, ArrowLeft: () => turn(-1), ArrowRight: () => turn(1), ArrowUp: () => turnPicture(-1), ArrowDown: () => turnPicture(1), s: putOff, z: undoLast, f: () => stage.fullscreen(), n: () => { showNew = !showNew; preview(); } }[e.key];
      if (!act || onButton || e.repeat && e.key === 'Enter') return false;
      act(); return true;
    },
  };
}
