// Vyn i Förslag och på titelns egen sida: bilden med logotypen, bytena av dem, thumbs, knapparna och tangenterna
/** Föregående och nästa, med vilken som visas emellan. Musen flyttar inte fokus hit, så Enter betyder samma sak som förut */
function swapper(cls, name, icons, labels, act) {
  const box = el('div', 'swap ' + cls), text = el('span', null, name), nr = el('small'), [prev, next] = [-1, 1].map((step, i) => button('', () => act(step), { before: icons[i], label: labels[i] }));
  text.append(nr); box.append(prev, text, next); box.onmousedown = e => e.preventDefault();
  box.set = (at, of) => { nr.textContent = of ? `${at + 1} / ${of}` : '…'; prev.disabled = next.disabled = !(of > 1); };
  return box;
}
/** picture(steg) och logo(steg): bläddra. thumb(vilken): en thumb valdes. look(): byt mellan det nuvarande och förslaget. save(): knappen längst upp.
 *  keys: tangenterna som visas, i kolumner */
function makeViewer({ picture, logo, thumb, look, save, link, keys: groups }) {
  const node = el('div', 'whole'), stage = makeStage({ nextPicture: () => picture(1), nextLogo: () => logo(1), whole: node });
  const pictures = swapper('across', 'Backdrop', ['left', 'right'], ['Föregående backdrop', 'Nästa backdrop'], picture), logos = swapper('down', 'Logo', ['up', 'down'], ['Föregående logotyp', 'Nästa logotyp'], logo);
  const today = button('Visa nuvarande', look, { cls: 'big', before: 'eye' }), take = button('Använd förslaget', save, { cls: 'big primary steady', before: 'check' });
  // Thumben: den som finns och den som görs av valen ovanför, och de enfärgade logotyperna som den och andra små bilder får
  const frame = el('div', 'frame'), deck = el('div', 'deck'), acts = el('div', 'acts'), keys = el('div', 'keys'), picks = thumbPicks(thumb);
  // Enter ska spara även efter ett klick här
  today.onmousedown = e => e.preventDefault();
  frame.append(stage.node, pictures, logos); acts.append(take, today); if (link) acts.append(link); deck.append(picks.node, acts); node.append(frame, deck);
  for (const group of groups) { const column = el('div'); for (const [k, t] of group) column.append(el('kbd', null, k), el('span', null, t)); keys.append(column); }
  return {
    node, stage, picks, pictures, logos, today, take, keys,
    /** Två lägen: förslaget, eller det som ligger i Jellyfin nu. Knapparna säger vad som händer i det läge man är i */
    mode(asNow) {
      today.lastChild.textContent = asNow ? 'Visa förslaget' : 'Visa nuvarande'; take.lastChild.textContent = asNow ? 'Behåll nuvarande' : 'Använd förslaget';
      take.classList.toggle('primary', !asNow); take.classList.toggle('filled', asNow);
      take.title = asNow ? 'Bilden, logotypen och thumben lämnas som de är och titeln blir klar' : '';
    },
  };
}
/** Nästa bild görs i ordning medan man tittar på den här. still(): tittar man på den fortfarande? */
function bakeNext(path, after, still) {
  if (after) Promise.resolve(path && bake({ path })).catch(() => {}).then(() => { if (still()) bake({ path: after }).catch(() => {}); });
}
