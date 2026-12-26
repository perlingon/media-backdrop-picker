// Detaljsidan: förhandsvisningen, alla backdrops, alla logotyper och säsongerna. Inget sparas förrän "Ta den"
const STEP = { text: 'Letar efter text i bilderna', dubbletter: 'Rensar ut dubbletter', avsnitt: 'Letar efter avsnittsbilder', personer: 'Räknar personer',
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
  let item = null, logos = null, seasons = null, gone = false, timer = null, showNew = true, moreOpen = false, textOpen = false, rejectedOpen = false, saving = false;
  // backdrop: undefined = den som är nu, 'auto' eller en sökväg. logo: 'current', null = ingen, eller kandidatens nyckel
  let chosen = { backdrop: undefined, logo: 'current' };
  const steps = [], stage = makeStage(), seg = nowOrNew(['Nu', 'Val'], on => { showNew = on; preview(); });
  const crumb = button(cameFrom === '#/forslag' ? 'Förslag' : 'Översikt', () => { location.hash = cameFrom; }, { cls: 'plain', before: 'left' });
  const head = el('h1'), sub = el('div', 'muted'), undo = button('Ångra', () => act('undo'), { cls: 'big', before: 'undo' }), take = button('Ta den', () => act('take'), { cls: 'big primary', before: 'check' });
  const auto = button('Välj automatiskt', chooseAuto, { cls: 'big' });
  const top = el('div', 'top'), under = el('div', 'under'), name = el('div'), acts = el('div', 'row');
  top.append(crumb); name.append(head, sub); acts.append(undo, auto, take); under.append(name, acts); stage.node.append(seg);
  const section = title => { const s = el('section', 'section'), r = el('div', 'row'), body = el('div'); r.append(el('h2', null, title)); s.append(r, body); return { s, r, body }; };
  const bd = section('Backdrop'), lg = section('Logotyp');
  const seasonsAt = el('div');
  view.append(top, stage.node, under, bd.s, lg.s, seasonsAt);
  bd.body.innerHTML = '<div class="empty">Hämtar bilder från TMDB' + DOTS + '</div>'; lg.body.innerHTML = '<div class="empty">Hämtar logotyper' + DOTS + '</div>';

  // ---------- förhandsvisningen ----------
  const candidate = key => logos?.candidates.find(c => c.key === key);
  const firstAuto = () => item?.backdrops.find(b => b.lang === null) || item?.backdrops[0];
  const isNow = b => item.current[0] === b.path || (!item.current[0] && item.override === b.path);
  const suggested = () => logos && !logos.choice && ['change', 'new'].includes(logos.status) ? logos.pick.key : null;
  function preview() {
    const t = titleOf(id), tag = item?.jfBackdrops[0]?.tag || (item ? null : t?.tag);
    const path = chosen.backdrop === 'auto' ? firstAuto()?.path : chosen.backdrop, c = candidate(chosen.logo);
    seg.set(showNew);
    const now = tag ? { id, tag } : null;
    stage.show({ name: item?.name || t?.name || '', seasons, backdrop: showNew && path && !(item && item.current[0] === path) ? { path } : now,
      logo: !showNew || chosen.logo === 'current' ? currentLogo(id, logos) : c ? { src: cropUrl(id, c), seen: c.seen, cropped: true } : null });
    take.disabled = saving || !item || item.busy; auto.disabled = saving || !item || item.busy; undo.hidden = !(item?.taken || logos?.choice);
    undo.disabled = saving || item?.busy;
  }
  const pick = more => { chosen = { ...chosen, ...more }; showNew = true; preview(); };
  function heading() {
    head.textContent = item.name; sub.replaceChildren([item.year, kindOf(item), seasons?.length ? `${seasons.length} säsong${seasons.length === 1 ? '' : 'er'}` : null].filter(Boolean).join(' · '));
    if (item.busy) sub.append(' · uppdaterar i Jellyfin'); else if (item.taken || item.reviewed) sub.append(' · klar');
  }
  function chooseAuto() { pick({ backdrop: 'auto', logo: logos?.pick?.key || 'current' }); backdrops(); logoCards(); toast('Bästa valen visas, inget är sparat än'); }

  // ---------- backdrops ----------
  function backdrops() {
    const body = bd.body, SHOW = 8, list = item.backdrops, path = chosen.backdrop === 'auto' ? firstAuto()?.path : chosen.backdrop;
    bd.r.replaceChildren(el('h2', null, 'Backdrop'), el('span', 'tag', list.length ? String(list.length) : ''));
    if (item.override) { const p = el('span', 'tag push row'); p.append(icon('pin', 14), 'Eget val'); bd.r.append(p); }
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
      if (path ? path === b.path : isNow(b)) { c.classList.add('preview'); c.setAttribute('aria-pressed', 'true'); }
      else if (item.override === b.path) c.classList.add('pinned'); else if (item.current[0] === b.path) c.classList.add('first');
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
      c.onclick = () => { pick({ backdrop: item.current[0] === b.path ? undefined : b.path }); backdrops(); };
      return c;
    };
    const grid = cards => { const g = el('div', 'grid'); g.append(...cards.map(card)); return g; };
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
    lg.body.replaceChildren();
    // Det egna valet är samma fil som kandidaten, annars får den i Jellyfin ett eget kort
    const mine = logos?.choice?.changed && list.find(c => c.url === logos.choice.url);
    const card = (value, box, seen, lines, title) => {
      const b = el('button', 'pick'), plate = el('div', 'plate'); b.type = 'button'; b.setAttribute('aria-pressed', chosen.logo === value); if (title) b.title = title;
      if (seen && seen.level < .4) plate.classList.add('light');
      plate.append(box); b.append(plate, ...lines.filter(Boolean).map(t => el('div', 'info' + (t.startsWith('Väljs bort') || t === 'Osäker' ? ' warn' : ''), t)));
      b.onclick = () => { pick({ logo: value }); logoCards(); };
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
    grid.append(...cards); lg.body.append(grid);
    if (bad.length) { const d = el('details'), g = el('div', 'grid logos'); d.open = rejectedOpen; d.ontoggle = () => { rejectedOpen = d.open; }; g.append(...bad.map(one)); d.append(el('summary', null, `Bortvalda (${bad.length})`), g); lg.body.append(d); }
  }
  async function loadLogos() {
    try { logos = await api('api/logos/' + id); }
    catch (e) { if (e.status !== 404) throw e; logos = await post('api/logos/' + id); }          // inte sökt än
    if (gone) return;
    chosen.logo = suggested() || 'current'; logoCards(); preview();
  }

  // ---------- att spara ----------
  async function act(what) {
    saving = true; preview();
    try {
      if (what === 'take') {
        const same = chosen.backdrop === undefined || item.override === chosen.backdrop;
        await post(`api/title/${id}/take`, { ...logos && { logo: chosen.logo }, ...!same && { backdrop: chosen.backdrop } });
      } else await post(`api/title/${id}/undo`);
      loadTitles().catch(() => {});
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
  async function load(again) {
    const r = await api(`api/item/${id}?quick`);
    if (gone) return;
    item = r; chosen = { backdrop: undefined, logo: 'current' };
    heading(); backdrops(); preview(); follow();
    await loadLogos().catch(e => { if (!gone) lg.body.replaceChildren(el('div', 'empty', e.message)); });
    if (again || gone || item.type !== 'Series') return;
    seasonsAt.append(seasonSection(item, list => { seasons = list; heading(); preview(); }));
  }
  preview();
  load().catch(e => { if (!gone) bd.body.replaceChildren(el('div', 'empty', 'Fel: ' + e.message)); });
  return {
    titles() { if (!item) preview(); },
    leave() { gone = true; clearTimeout(timer); closeZoom(); },
    key(e) {
      if (e.key === 'f') return stage.fullscreen(), true;
      if (e.key === 'n') { showNew = !showNew; preview(); return true; }
      return false;
    },
  };
}
