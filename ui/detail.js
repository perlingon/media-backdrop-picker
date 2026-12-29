// Titelns egen sida: samma vy som i Förslag, och under den alla backdrops, alla logotyper och säsongerna
const STEP = { text: 'Letar efter text i bilderna', dubbletter: 'Rensar ut dubbletter', avsnitt: 'Letar efter avsnittsbilder', personer: 'Räknar personer', ljusstyrka: 'Mäter ljusstyrkan',
  nyckelbilder: 'Jämför med seriens affischer', 'säsonger': 'Jämför med säsongsaffischerna' };
const langBadge = b => el('span', 'b ' + (b.lang ? 'lang' : 'tl'), b.lang ? 'text: ' + b.lang : 'textlös');
const cropUrl = (id, c) => `api/logos/${id}/crop/${c.key}`;
/** Logotypen som ligger i Jellyfin nu, så som förhandsvisningen vill ha den */
const currentLogo = (id, d) => d?.current ? { src: `api/samples/${id}/Logo?tag=${d.current.tag}`, seen: d.current.seen } : null;
function facts(c) {
  const s = c.seen, out = [];
  if (c.provider) out.push(c.provider === 'TheMovieDb' ? 'TMDB' : c.provider);
  if ('lang' in c) out.push(c.lang || 'utan språk');
  if (s && !s.empty) out.push(`${s.box[2]}×${s.box[3]}`, s.oneTone ? 'en ton' : s.grey ? 'gråskala' : 'färg', ...s.shadow ? ['skugga'] : [], ...s.opaque ? ['ej genomskinlig'] : []);
  return out.join(' · ');
}

function detailPage(view, id) {
  let item = null, logos = null, seasons = null, gone = false, timer = null, moreOpen = false, textOpen = false, rejectedOpen = false, saving = false, saved = null;
  // backdrop: undefined = den som är nu, 'auto' eller en sökväg. logo: 'current', null = ingen, eller kandidatens nyckel. thumb: undefined = som det är
  // asNow: det som ligger i Jellyfin visas. Finns det inget nytt förslag börjar man där, och touched säger om man har valt något själv
  const NOW = { backdrop: undefined, logo: 'current' };
  let chosen = NOW, asNow = true, touched = false, thumbs = null, turn = 0;
  const steps = [], viewer = makeViewer({ picture: step => turnPicture(step), logo: step => turnLogo(step), thumb: what => pick({ thumb: what }), look: () => look(!asNow), save: () => act('take'),
    keys: [[['↵', 'Använd eller behåll'], ['Z', 'Ångra']], [['← →', 'Byt backdrop'], ['↑ ↓', 'Byt logo'], ['T', 'Byt thumb']], [['N', 'Nuvarande eller förslaget'], ['F', 'Helskärm']]] });
  const { stage, picks, take, today } = viewer; picks.clear();
  const back = cameFrom === '#/forslag' ? 'Förslag' : 'Översikt', crumb = button('', () => { location.hash = cameFrom; }, { cls: 'plain', before: 'left', label: 'Tillbaka till ' + back });
  const head = el('h1'), sub = el('span', 'muted'), undo = button('Ångra', () => act('undo'), { cls: 'plain', before: 'undo' }), top = el('div', 'top');
  undo.classList.add('left'); undo.hidden = true; top.append(crumb, head, sub, undo);
  const section = title => { const s = el('section', 'section'), r = el('div', 'row'), body = el('div'); r.append(el('h2', null, title)); s.append(r, body); return { s, r, body }; };
  const bd = section('Backdrop'), lg = section('Logotyp');
  // Serier med säsonger: säsongerna till vänster och fyra av varje till höger, tills man öppnar en av dem i full bredd
  const wide = el('div'), two = el('div'), side = el('div', 'side'), seasonsAt = el('div'), opened = new Set();
  two.append(side, seasonsAt); view = view.appendChild(el('div', 'browse')); view.append(top, viewer.node, wide, two, viewer.keys); arrange();
  bd.body.innerHTML = '<div class="empty">Hämtar bilder från TMDB' + DOTS + '</div>'; lg.body.innerHTML = '<div class="empty">Hämtar logotyper' + DOTS + '</div>';

  // ---------- kolumnerna ----------
  function arrange() {
    const columns = (item || titleOf(id))?.type === 'Series' && !(seasons && !seasons.length), all = [bd, lg], few = all.filter(x => columns && !opened.has(x));
    wide.append(...all.filter(x => !few.includes(x)).map(x => x.s)); side.append(...few.map(x => x.s));
    two.classList.toggle('two', few.length > 0);
  }
  const few = x => x.s.parentNode === side;
  function open(x, on) {
    const y = x.s.getBoundingClientRect().top;
    if (on) opened.add(x); else opened.delete(x);
    arrange(); backdrops(); logoCards(); hold(x.s, y);
    x.s.querySelector('.toggle')?.focus({ preventScroll: true });
    if (on) toTop(x.s);
  }
  function expand(on) {
    const s = seasonsAt.firstChild, y = s.getBoundingClientRect().top;
    two.classList.toggle('stacked', on); hold(s, y); s.querySelector(on ? '.fewer' : '.showall').focus({ preventScroll: true });
    if (on) toTop(s); else if (s.getBoundingClientRect().top < 70) toTop(s);
  }
  /** Fyra kort, det valda är alltid med. De går inte att välja här, ett klick visar alla */
  function glance(x, cards, chosen) {
    const at = cards.findIndex(chosen), box = el('div', 'glance'), grid = el('div', 'grid'), all = button('Visa alla', () => open(x, true), { cls: 'showall', label: `Visa alla: ${x === bd ? 'backdrops' : 'logotyper'}` });
    grid.inert = true; grid.append(...at > 3 ? [...cards.slice(0, 3), cards[at]] : cards.slice(0, 4)); box.append(grid, all);
    return box;
  }
  /** Till höger om rubriken: Visa alla, eller Visa färre när raden är öppen */
  function toggle(x) {
    if (!few(x) && !(opened.has(x) && item?.type === 'Series' && seasons?.length !== 0)) return;
    x.r.append(button(few(x) ? 'Visa alla' : 'Visa färre', () => open(x, !opened.has(x)), { cls: 'toggle' + (x.r.querySelector('.push') ? '' : ' push') }));
  }

  // ---------- förhandsvisningen ----------
  const candidate = key => logos?.candidates.find(c => c.key === key);
  const firstAuto = () => item?.backdrops.find(b => b.lang === null) || item?.backdrops[0];
  const shownLogo = () => asNow ? 'current' : chosen.logo;
  const suggested = () => logos && !logos.choice && ['change', 'new'].includes(logos.status) ? logos.pick.key : null;
  /** Sökvägen som är vald, null = den som ligger i Jellyfin nu */
  const pathOf = () => { const p = chosen.backdrop === 'auto' ? firstAuto()?.path : chosen.backdrop; return p && item && p !== item.current[0] ? p : null; };
  const mineOf = () => logos?.choice?.changed && logos.candidates.find(c => c.url === logos.choice.url);
  /** Det att bläddra bland: den som är nu, de som duger, och den valda även om den inte är en av dem */
  function pictures() {
    if (!item) return [];
    const path = pathOf(), list = [null, ...item.backdrops.filter(b => b.lang === null && b.path !== item.current[0]).map(b => b.path)];
    return list.includes(path) ? list : [...list, path];
  }
  function logoValues() {
    if (!logos) return [];
    const mine = mineOf(), list = logos.candidates.filter(c => !c.reject).map(c => c === mine ? 'current' : c.key);
    if (currentLogo(id, logos) && !mine) list.splice(suggested() ? 1 : 0, 0, 'current');
    return list.includes(chosen.logo) || (chosen.logo === 'current' && !currentLogo(id, logos)) ? list : [...list, chosen.logo];
  }
  const thumbNow = () => !thumbs?.ours ? 'kept' : thumbs.url ? { url: thumbs.url } : 'made', thumbFor = () => chosen.thumb || thumbDefault(thumbs);
  /** Är förslaget detsamma som det som ligger i Jellyfin? */
  const nothingNew = () => !pathOf() && chosen.logo === 'current' && (!thumbs || JSON.stringify(thumbFor()) === JSON.stringify(thumbNow()));
  function preview() {
    const t = titleOf(id), tag = item?.jfBackdrops[0]?.tag || (item ? null : t?.tag), ready = !!item && !!logos && !saving && !item.busy;
    const path = asNow ? null : pathOf(), key = asNow ? 'current' : chosen.logo, c = candidate(key), pics = pictures(), keys = logoValues();
    // Det som nyss sparades visas medan det läggs in
    const now = saved && item?.busy ? { path: saved } : tag ? { id, tag } : null;
    viewer.mode(asNow); viewer.pictures.set(pics.indexOf(path), pics.length); viewer.logos.set(Math.max(keys.indexOf(key), 0), keys.length);
    stage.show({ name: item?.name || t?.name || '', backdrop: path ? { path } : now, pictures: pics.length > 1, logos: keys.length > 1,
      logo: key === 'current' ? currentLogo(id, logos) : c ? { src: cropUrl(id, c), seen: c.seen, cropped: true } : null });
    take.disabled = !ready || (asNow && t?.state === 'done'); today.disabled = !ready || (asNow && nothingNew()); today.title = ready && today.disabled ? 'Det finns inget annat förslag' : '';
    undo.hidden = !(item?.taken || logos?.choice); undo.disabled = saving || item?.busy;
    picks.show({ id, thumbs, what: asNow ? thumbNow() : thumbFor(), turn, backdrop: path, logo: !item || !logos ? undefined : key === 'current' && !currentLogo(id, logos) ? null : key });
  }
  /** Har man inte valt något än utgår man från det som visas */
  function pick(more) { if (asNow && !touched) chosen = NOW; chosen = { ...chosen, ...more }; asNow = false; touched = true; preview(); mark(); }
  function look(on) { if (!item || !logos) return; asNow = on; preview(); mark(); }
  function turnPicture(step) {
    const list = pictures(), n = list.length;
    if (n < 2) return;
    const at = (list.indexOf(asNow && !touched ? null : pathOf()) + step + n) % n, mine = turn;
    pick({ backdrop: list[at] || undefined });
    bakeNext(list[at], list[(at + step + n) % n], () => !gone && mine === turn && pathOf() === list[at]);
  }
  function turnLogo(step) {
    const list = logoValues(), n = list.length;
    if (n < 2) return;
    pick({ logo: list[(list.indexOf(asNow && !touched ? 'current' : chosen.logo) + step + n) % n] });
  }
  /** Ett nytt förslag visas direkt. Annars visas det som är nu, och förslaget är det bästa som finns */
  function start() {
    const pick = logos.pick?.key, same = logos.status === 'same' || !pick || pick === mineOf()?.key;
    asNow = !suggested(); chosen = suggested() ? { backdrop: undefined, logo: suggested() } : { backdrop: 'auto', logo: same ? 'current' : pick };
  }
  function heading() {
    head.textContent = item.name; sub.replaceChildren([item.year, kindOf(item), seasons?.length ? `${seasons.length} säsong${seasons.length === 1 ? '' : 'er'}` : null].filter(Boolean).join(' · '));
    if (item.busy) sub.append(' · uppdaterar i Jellyfin'); else if (item.taken || item.reviewed) sub.append(' · klar');
  }

  // ---------- backdrops ----------
  /** Ramen: blå för den som visas, annars för eget val och den som är först */
  function colour(c) {
    const path = asNow ? null : pathOf(), on = path ? path === c.path : c.path === item.current[0] || (!item.current[0] && item.override === c.path);
    c.classList.toggle('preview', on); c.classList.toggle('pinned', !on && item.override === c.path); c.classList.toggle('first', !on && item.override !== c.path && item.current[0] === c.path);
    c.setAttribute('aria-pressed', on);
  }
  /** Efter ett val. Med bara fyra kort kan den valda behöva få plats, annars räcker det att flytta ramen */
  function mark() {
    if (item) { if (few(bd)) backdrops(); else bd.body.querySelectorAll('.card').forEach(colour); }
    if (logos) { if (few(lg)) logoCards(); else lg.body.querySelectorAll('.pick').forEach(b => b.setAttribute('aria-pressed', b.logo === shownLogo())); }
  }
  function backdrops() {
    const body = bd.body, SHOW = 8, list = item.backdrops;
    bd.r.replaceChildren(el('h2', null, 'Backdrop'), el('span', 'tag', list.length ? String(list.length) : ''));
    if (item.override) { const p = el('span', 'tag push row'); p.append(icon('pin', 14), 'Eget val'); bd.r.append(p); }
    if (list.length) toggle(bd);
    body.replaceChildren();
    if (item.pending?.length) {
      item.pending.forEach(p => { if (!steps.includes(p)) steps.push(p); });
      const box = el('div', 'steps');
      steps.forEach(p => { const r = el('div', item.pending.includes(p) ? '' : 'done'); r.innerHTML = item.pending.includes(p) ? (STEP[p] || p) + DOTS : '✓ ' + (STEP[p] || p); box.append(r); });
      box.append(el('div', 'sub', 'Ordningen uppdateras av sig själv när allt är klart.')); body.append(box);
    }
    if (!list.length) return body.append(el('div', 'empty', item.tmdb === null ? 'Titeln saknar TMDB-id i Jellyfin.' : 'TMDB har inga backdrops för den här titeln.'));
    const card = b => {
      const c = el('button', 'card'); c.type = 'button';
      c.path = b.path; colour(c);
      const img = el('img'); img.loading = 'lazy'; img.alt = ''; img.src = b.thumb || full(b.path, 'w500');
      const badges = el('div', 'badges'); badges.append(langBadge(b));
      if (b.textGuess) { badges.lastChild.textContent = 'textlös?'; badges.lastChild.title = 'Märkt med språk på TMDB, men ingen text hittades i bilden'; }
      if (b.provider) badges.append(el('span', 'b src', b.provider));
      if (b.keyart) badges.append(el('span', 'b keyart', 'Nyckelbild'));
      if (b.episode) badges.append(el('span', 'b episode', b.episode));
      if (b.seasons) badges.append(el('span', 'b seasonal', b.seasons.length > 2 ? 'Säsong ' + b.seasons.length + ' st' : b.seasons.join(', ')));
      if (item.override === b.path) badges.append(el('span', 'b pin', 'eget val'));
      else if (item.current.includes(b.path)) badges.append(el('span', 'b cur', item.current[0] === b.path ? 'nu #1' : 'i Jellyfin'));
      const own = (b.groupVotes ?? b.votes) - (b.textVotes || 0), meta = el('div', 'meta');
      meta.append(el('span', 'b', `${own} röster${b.dups ? ' totalt' : ''}${b.textVotes ? ' + ' + b.textVotes + ' från textversion' : ''} · ${b.w ? b.w + 'px' : 'storlek okänd'}${b.dups ? ' · +' + b.dups + ' lika' : ''}`));
      c.append(img, badges, meta);
      c.onclick = () => pick({ backdrop: item.current[0] === b.path ? undefined : b.path });
      return c;
    };
    const grid = cards => { const g = el('div', 'grid'); g.append(...cards.map(card)); return g; };
    if (few(bd)) return body.append(glance(bd, list.map(card), c => c.classList.contains('preview')));
    body.append(grid(list.slice(0, SHOW)));
    const rest = list.slice(SHOW), plain = rest.filter(b => b.lang === null), text = rest.filter(b => b.lang !== null);
    if (!rest.length) return;
    // Är öppen medan man klickar runt, sidan ritas om för varje val
    const more = el('details'); more.open = moreOpen; more.ontoggle = () => { moreOpen = more.open; };
    more.append(el('summary', null, `Visa fler backdrops (${plain.length}${text.length ? ' + ' + text.length + ' med text' : ''})`));
    if (plain.length) more.append(grid(plain));
    if (text.length) { const d = el('details'); d.open = textOpen; d.ontoggle = () => { textOpen = d.open; }; d.append(el('summary', null, `Med text (${text.length})`), grid(text)); more.append(d); }
    body.append(more);
  }

  // ---------- logotyper ----------
  function logoCards() {
    const list = logos?.candidates || [], good = list.filter(c => !c.reject), bad = list.filter(c => c.reject);
    lg.r.replaceChildren(el('h2', null, 'Logotyp'), el('span', 'tag', list.length ? String(list.length) : ''));
    toggle(lg); lg.body.replaceChildren();
    // Det egna valet är samma fil som kandidaten, annars får den i Jellyfin ett eget kort
    const mine = mineOf();
    const card = (value, box, seen, lines, title) => {
      const b = el('button', 'pick'), plate = el('div', 'plate'); b.type = 'button'; b.logo = value; b.setAttribute('aria-pressed', shownLogo() === value); if (title) b.title = title;
      if (seen && seen.level < .4) plate.classList.add('light');
      plate.append(box); b.append(plate, ...lines.filter(Boolean).map(t => el('div', 'info' + (t.startsWith('Väljs bort') || t === 'Osäker' ? ' warn' : ''), t)));
      b.onclick = () => pick({ logo: value });
      return b;
    };
    const one = c => {
      const e = card(c === mine ? 'current' : c.key, logoBox(c.thumb || c.url, c.seen), c.seen, [c === mine ? 'Nu i Jellyfin' : c.reject ? 'Väljs bort: ' + c.reject : c.key === logos.pick?.key ? 'Förslag' : null, facts(c), c.unsure ? 'Osäker' : null], c.seen?.text && 'Läst text: ' + c.seen.text);
      e.classList.toggle('rejected', !!c.reject); e.querySelector('img').loading = 'lazy';
      return e;
    };
    const grid = el('div', 'grid logos'), cards = good.map(one), now = currentLogo(id, logos);
    if (now && !mine) cards.splice(suggested() ? 1 : 0, 0, card('current', logoBox(now.src, now.seen), now.seen, ['Nu i Jellyfin', facts(logos.current)]));
    cards.push(card(now ? null : 'current', el('span', null, 'Ingen logotyp'), null, [now ? null : 'Nu i Jellyfin', 'Titeln visas som text']));
    if (few(lg)) return lg.body.append(glance(lg, cards, c => c.getAttribute('aria-pressed') === 'true'));
    grid.append(...cards); lg.body.append(grid);
    if (bad.length) { const d = el('details'), g = el('div', 'grid logos'); d.open = rejectedOpen; d.ontoggle = () => { rejectedOpen = d.open; }; g.append(...bad.map(one)); d.append(el('summary', null, `Bortvalda (${bad.length})`), g); lg.body.append(d); }
  }
  async function loadLogos() {
    try { logos = await api('api/logos/' + id); }
    catch (e) { if (e.status !== 404) throw e; logos = await post('api/logos/' + id); }          // inte sökt än
    if (gone) return;
    if (!touched) start();
    logoCards(); backdrops(); preview();
  }

  // ---------- att spara ----------
  async function act(what) {
    if (what === 'take' ? take.disabled : undo.hidden || undo.disabled) return;
    saving = true; preview();
    try {
      if (what === 'take') {
        // Det nuvarande lämnas som det är, även en thumb som vi har gjort
        const path = pathOf(), thumb = asNow ? !thumbs || thumbs.ours ? null : 'kept' : chosen.thumb || (thumbFor()?.url ? thumbFor() : null);
        saved = asNow ? null : path;
        await post(`api/title/${id}/take`, asNow ? { logo: 'current', ...thumb && { thumb } } : { logo: chosen.logo, ...path && { backdrop: chosen.backdrop }, ...thumb && { thumb } });
      } else { saved = null; await post(`api/title/${id}/undo`); }
      await loadTitles().catch(() => {});
      if (gone) return;
      if (what === 'take' && cameFrom === '#/forslag') { toast('Sparad'); location.hash = cameFrom; return; }
      toast(what === 'take' ? 'Sparad' : 'Återställd');
      await load(true);
    } catch (e) { failed(e); } finally { saving = false; if (!gone && item) preview(); }
  }

  // ---------- att hämta ----------
  /** Väntar på bättre ordning och på att bilderna läggs in i Jellyfin */
  function follow(n = 0) {
    clearTimeout(timer);
    if (gone || !(item.busy || item.pending?.length) || n > 200) return;
    timer = setTimeout(async () => {
      const r = await api(`api/item/${id}?quick`).catch(() => null);
      if (gone) return;
      if (r) {
        const changed = JSON.stringify([r.backdrops, r.pending, r.busy, r.jfBackdrops]) !== JSON.stringify([item.backdrops, item.pending, item.busy, item.jfBackdrops]), wasBusy = item.busy;
        item = r;
        if (wasBusy && !r.busy) {
          turn++; saved = null; getThumbs(5);
          const s = await api(`api/item/${id}/busy`).catch(() => null);
          if (s?.last?.status === 'error') toast('Fel: ' + s.last.error); else if (s?.last?.status === 'none') toast('Inga textlösa backdrops att använda');
          loadTitles().catch(() => {});
        }
        if (gone) return;
        if (changed) { const y = scrollY; heading(); backdrops(); preview(); scrollTo(0, y); }
      }
      follow(n + 1);
    }, item.busy ? 1500 : 4000);
  }
  /** tries: efter ett val görs thumben strax efter att bilderna lagts in, så fråga igen tills den som ska ligga där gör det */
  async function getThumbs(tries = 0) {
    const mine = turn, old = () => gone || mine !== turn;
    await loadThumbs(id, old, t => { thumbs = { ...t, found: t.found || thumbs?.found }; preview(); });
    if (tries && !old() && thumbs && (thumbs.gets !== 'kept') !== thumbs.ours) setTimeout(() => { if (!old()) getThumbs(tries - 1); }, 2000);
  }
  async function load(again) {
    const r = await api(`api/item/${id}?quick`);
    if (gone) return;
    item = r; chosen = NOW; asNow = true; touched = false; turn++; arrange();
    getThumbs(again ? 5 : 0);
    heading(); backdrops(); preview(); follow();
    await loadLogos().catch(e => { if (!gone) lg.body.replaceChildren(el('div', 'empty', e.message)); });
    if (again || gone || item.type !== 'Series') return;
    seasonsAt.append(seasonSection(item, list => { seasons = list; heading(); if (!list.length) { arrange(); backdrops(); if (logos) logoCards(); } }, expand));
  }
  preview();
  load().catch(e => { if (!gone) bd.body.replaceChildren(el('div', 'empty', 'Fel: ' + e.message)); });
  return {
    titles() { if (!item) preview(); },
    leave() { gone = true; picks.leave(); clearTimeout(timer); closeZoom(); },
    key(e) {
      // Säsongernas knappar har sin egen Enter, och har man rullat förbi bilden rullar piltangenterna sidan
      const onButton = e.key === 'Enter' && e.target.closest('button, a') && (byKey || e.target.closest('.srow, .scands')), past = e.key.startsWith('Arrow') && stage.node.getBoundingClientRect().bottom < 120;
      const run = { Enter: () => act('take'), ArrowLeft: () => turnPicture(-1), ArrowRight: () => turnPicture(1), ArrowUp: () => turnLogo(-1), ArrowDown: () => turnLogo(1), n: () => { if (!today.disabled) look(!asNow); }, z: () => act('undo'), f: () => stage.fullscreen(),
        t: () => { if (thumbs && logos && item) pick({ thumb: picks.other() }); } }[e.key];
      if (run && !onButton && !past && !(e.repeat && e.key === 'Enter')) { run(); return true; }
      return false;
    },
  };
}
