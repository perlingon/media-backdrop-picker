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
  return { list: [null, ...d.backdrops.filter(b => b.lang === null && b.path !== now).map(b => b.path)], done: !['dubbletter', 'ljusstyrka'].some(p => d.pending.includes(p)) };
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
  const count = el('span', 'muted left'), undo = button('Ångra', undoLast, { cls: 'plain', before: 'undo' });
  const head = el('h1'), year = el('span', 'muted');
  const top = el('div', 'top'), all = el('div'), finished = el('div', 'finished');
  // En kolumn för vad som sparas, en för vad som byts och en för vad som visas
  const viewer = makeViewer({ picture: step => turnPicture(step), logo: step => turn(step), thumb: what => { thumb = what; look(false); }, look: () => look(!asNow), save: takeIt,
    link: button('Öppna alla bilder', () => openTitle(title.id), { cls: 'plain' }),
    keys: [[['↵', 'Använd eller behåll'], ['H', 'Hoppa över'], ['Z', 'Ångra']], [['← →', 'Byt backdrop'], ['↑ ↓', 'Byt logo'], ['T', 'Byt thumb']], [['N', 'Nuvarande eller förslaget'], ['F', 'Helskärm']]] });
  const { stage, picks, take, today } = viewer;
  undo.classList.add('push'); top.append(head, year, count, undo); all.append(viewer.node, viewer.keys);
  view = view.appendChild(el('div', 'browse')); view.append(top, all, finished);
  all.hidden = true;

  const showThumbs = () => picks.show({ id: title.id, thumbs, what: asNow ? 'kept' : thumb || thumbDefault(thumbs), logo: data?.list[at]?.key, backdrop: pics[pic], turn: shown });
  function clearThumbs() { thumbs = thumb = null; picks.clear(); showThumbs(); }
  function look(on) { if (data) { asNow = on; preview(); } }
  function preview() {
    if (!data) return;
    viewer.mode(asNow); take.disabled = !asNow && !data.list.length;
    const c = data.list[at], own = currentLogo(title.id, data.logos);
    viewer.pictures.set(pic, pics.length); viewer.logos.set(at, data.list.length);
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
    head.textContent = title.name; year.textContent = title.year || ''; asNow = false; viewer.mode(asNow); take.disabled = today.disabled = true; viewer.pictures.set(0, 0); viewer.logos.set(0, 0); stage.wait();
    try {
      const got = await prepare(title);
      if (gone || mine !== shown) return;
      data = got; today.disabled = false; preview();
      loadThumbs(title.id, () => gone || mine !== shown, t => { thumbs = t; showThumbs(); });
      list.slice(1, 3).forEach(t => prepare(t).catch(() => {}));
      findPictures(mine).then(() => { if (!gone && mine === shown && list[1]) picturesOf(list[1]).catch(() => {}); });
    } catch (e) { if (!gone && mine === shown) { failed(e); stage.show({ name: title.name, backdrop: title.tag ? { id: title.id, tag: title.tag } : null, logo: null }); } }
  }
  /** Bilderna får komma lite senare. Är dubbletterna inte bortsorterade eller ljusheten inte mätt än hämtas de igen, så länge man inte har börjat bläddra */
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
    const mine = shown, here = pic;
    bakeNext(pics[pic], pics[(pic + step + pics.length) % pics.length], () => !gone && mine === shown && here === pic);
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
  window.focus();                              // sidan ligger i en ram i Jellyfin
  open();
  return {
    tab: 'suggest',
    // Titeln man tittar på får stå kvar när listan uppdateras
    titles() { if (!title || titleOf(title.id)?.state !== 'new') open(); else { title = titleOf(title.id); count.textContent = `${nr(waiting().length)} kvar`; } },
    leave() { gone = true; picks.leave(); },
    key(e) {
      const onButton = e.key === 'Enter' && byKey && e.target.closest('button, a');
      const act = { Enter: takeIt, ArrowLeft: () => turnPicture(-1), ArrowRight: () => turnPicture(1), ArrowUp: () => turn(-1), ArrowDown: () => turn(1), n: () => look(!asNow), h: putOff, z: undoLast, f: () => stage.fullscreen(), t: () => { if (thumbs && data?.list[at]) { thumb = picks.other(); look(false); } } }[e.key];
      if (!act || onButton || e.repeat && e.key === 'Enter') return false;
      act(); return true;
    },
  };
}
