// Förslag: en titel i taget. "Använd förslaget" sparar och går vidare direkt, det som sparas gör det i bakgrunden
const prepared = new Map();
/** Allt en titel behöver, hämtat i förväg så att nästa visas på en gång */
function prepare(t) {
  if (!prepared.has(t.id)) {
    const made = (async () => {
      const logos = await api('api/logos/' + t.id), list = logos.candidates.filter(c => !c.reject);
      // Bara den första: beskärningen kan ta tid medan en skanning pågår, och webbläsaren hämtar bara några bilder åt gången
      list.slice(0, 1).forEach(c => { new Image().src = cropUrl(t.id, c); });
      if (t.tag) bake({ id: t.id, tag: t.tag }).catch(() => {});
      return { logos, list };
    })();
    prepared.set(t.id, made); made.catch(() => prepared.delete(t.id));
  }
  return prepared.get(t.id);
}
/** Bilderna att bläddra bland: den som ligger i Jellyfin (null) och sedan de textlösa, de som rankas högst först */
async function pictures(t) {
  const d = await api(`api/item/${t.id}?quick`), now = d.current[0] || d.override;
  return { list: [null, ...d.backdrops.filter(b => b.lang === null && b.path !== now).map(b => b.path)], done: !d.pending.includes('dubbletter') };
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
  let title = null, data = null, at = 0, pics = [null], pic = 0, thumbs = null, thumb = null, asNow = false, gone = false, shown = 0;
  const whole = el('div', 'whole'), stage = makeStage({ nextPicture: () => turnPicture(1), nextLogo: () => turn(1), whole });
  const count = el('span', 'muted left'), undo = button('Ångra', undoLast, { cls: 'plain', before: 'undo' });
  const head = el('h1'), year = el('span', 'muted');
  /** Föregående och nästa, med vilken som visas emellan. Musen flyttar inte fokus hit, så Enter betyder samma sak som förut */
  const swapper = (cls, name, icons, labels, act) => {
    const box = el('div', 'swap ' + cls), text = el('span', null, name), nr = el('small'), [prev, next] = [-1, 1].map((step, i) => button('', () => act(step), { before: icons[i], label: labels[i] }));
    text.append(nr); box.append(prev, text, next); box.onmousedown = e => e.preventDefault();
    box.set = (at, of) => { nr.textContent = of ? `${at + 1} / ${of}` : '…'; prev.disabled = next.disabled = !(of > 1); };
    return box;
  };
  const backdropSwap = swapper('across', 'Backdrop', ['left', 'right'], ['Föregående backdrop', 'Nästa backdrop'], step => turnPicture(step));
  const logoSwap = swapper('down', 'Logo', ['up', 'down'], ['Föregående logotyp', 'Nästa logotyp'], step => turn(step));
  const today = button('Visa nuvarande', () => look(!asNow), { cls: 'big', before: 'eye' }), take = button('Använd förslaget', takeIt, { cls: 'big primary', before: 'check' });
  const top = el('div', 'top'), deck = el('div', 'deck'), acts = el('div', 'acts'), keys = el('div', 'keys'), all = el('div'), finished = el('div', 'finished');
  // Thumben: den som finns och den som görs av valen ovanför, och de enfärgade logotyperna som den och andra små bilder får
  const frame = el('div', 'frame'), picks = thumbPicks(what => { thumb = what; look(false); });
  undo.classList.add('push'); take.classList.add('steady');
  top.append(head, year, count, undo);
  // Enter ska spara även efter ett klick här
  today.onmousedown = e => e.preventDefault();
  acts.append(take, today, button('Öppna alla bilder', () => openTitle(title.id), { cls: 'plain' })); deck.append(picks.node, acts);
  // En kolumn för vad som sparas, en för vad som byts och en för vad som visas
  for (const group of [[['↵', 'Använd eller behåll'], ['H', 'Hoppa över'], ['Z', 'Ångra']], [['← →', 'Byt backdrop'], ['↑ ↓', 'Byt logo'], ['T', 'Byt thumb']], [['N', 'Nuvarande eller förslaget'], ['F', 'Helskärm']]]) {
    const column = el('div'); for (const [k, t] of group) column.append(el('kbd', null, k), el('span', null, t)); keys.append(column);
  }
  frame.append(stage.node, backdropSwap, logoSwap); view = view.appendChild(el('div', 'browse')); whole.append(frame, deck); all.append(whole, keys); view.append(top, all, finished);
  all.hidden = true;

  const showThumbs = () => picks.show({ id: title.id, thumbs, what: asNow ? 'kept' : thumb || thumbDefault(thumbs), logo: data?.list[at]?.key, backdrop: pics[pic], turn: shown });
  function clearThumbs() { thumbs = thumb = null; picks.clear(); showThumbs(); }
  /** Två lägen: förslaget, eller det som ligger i Jellyfin nu. Knapparna säger vad som händer i det läge man är i */
  function buttons() {
    today.lastChild.textContent = asNow ? 'Visa förslaget' : 'Visa nuvarande'; take.lastChild.textContent = asNow ? 'Behåll nuvarande' : 'Använd förslaget';
    take.classList.toggle('primary', !asNow); take.classList.toggle('filled', asNow);
    take.title = asNow ? 'Bilden, logotypen och thumben lämnas som de är och titeln blir klar' : '';
  }
  function look(on) { if (data) { asNow = on; preview(); } }
  function preview() {
    if (!data) return;
    buttons(); take.disabled = !asNow && !data.list.length;
    const c = data.list[at], own = currentLogo(title.id, data.logos);
    backdropSwap.set(pic, pics.length); logoSwap.set(at, data.list.length);
    stage.show({ name: title.name, backdrop: pics[pic] && !asNow ? { path: pics[pic] } : title.tag ? { id: title.id, tag: title.tag } : null,
      pictures: !asNow && pics.length > 1, logos: !asNow && data.list.length > 1, logo: asNow ? own : c ? { src: cropUrl(title.id, c), seen: c.seen, cropped: true } : null });
    showThumbs();
  }
  async function open() {
    const list = waiting(); title = list[0] || null; data = null; undo.disabled = false; undo.hidden = !taken.length;
    count.textContent = title ? `${nr(list.length)} kvar` : '';
    head.hidden = year.hidden = !title; all.hidden = !title; finished.hidden = !!title;
    if (!title && document.fullscreenElement) document.exitFullscreen();
    if (!title) { finished.textContent = loaded ? 'Inga fler förslag just nu.' : 'Hämtar…'; return; }
    const mine = ++shown; at = 0; pics = [null]; pic = 0; clearThumbs();
    head.textContent = title.name; year.textContent = title.year || ''; asNow = false; buttons(); take.disabled = today.disabled = true; backdropSwap.set(0, 0); logoSwap.set(0, 0); stage.wait();
    try {
      const got = await prepare(title);
      if (gone || mine !== shown) return;
      data = got; today.disabled = false; preview();
      loadThumbs(title.id, () => gone || mine !== shown, t => { thumbs = t; showThumbs(); });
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
    pic = (pic + step + pics.length) % pics.length; asNow = false; preview();
    // Nästa görs i ordning medan man tittar på den här
    const mine = shown, here = pic, after = pics[(pic + step + pics.length) % pics.length];
    if (after) Promise.resolve(pics[pic] && bake({ path: pics[pic] })).catch(() => {}).then(() => { if (!gone && mine === shown && here === pic) bake({ path: after }).catch(() => {}); });
  }
  function turn(step) { if (!data?.list.length) return; at = (at + step + data.list.length) % data.list.length; asNow = false; preview(); }
  function takeIt() {
    if (data && asNow) save({ logo: 'current', thumb: 'kept' });
    else if (data?.list[at]) save({ logo: data.list[at].key, backdrop: pics[pic] || undefined, thumb: thumb || (thumbDefault(thumbs)?.url ? thumbDefault(thumbs) : undefined) });
  }
  function save(what) {
    const t = title, { backdrop } = what;
    t.state = 'done'; taken.push(t.id); showCount(); open();
    saves = saves.then(() => post(`api/title/${t.id}/take`, what)).then(() => {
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
  // Enter sparar även när en länk eller knapp har fokus efter ett klick. Bara den man har gått till med tangenterna får sin egen Enter
  let byKey = false;
  const focused = e => { byKey = e.target.matches?.(':focus-visible'); };
  addEventListener('focusin', focused);
  window.focus();                              // sidan ligger i en ram i Jellyfin
  open();
  return {
    tab: 'suggest',
    // Titeln man tittar på får stå kvar när listan uppdateras
    titles() { if (!title || titleOf(title.id)?.state !== 'new') open(); else { title = titleOf(title.id); count.textContent = `${nr(waiting().length)} kvar`; } },
    leave() { gone = true; removeEventListener('focusin', focused); picks.leave(); },
    key(e) {
      const onButton = e.key === 'Enter' && byKey && e.target.closest('button, a');
      const act = { Enter: takeIt, ArrowLeft: () => turnPicture(-1), ArrowRight: () => turnPicture(1), ArrowUp: () => turn(-1), ArrowDown: () => turn(1), n: () => look(!asNow), h: putOff, z: undoLast, f: () => stage.fullscreen(), t: () => { if (thumbs && data?.list[at]) { thumb = picks.other(); look(false); } } }[e.key];
      if (!act || onButton || e.repeat && e.key === 'Enter') return false;
      act(); return true;
    },
  };
}
