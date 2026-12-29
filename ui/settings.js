// Inställningar: hur backdrops och logotyperna väljs och om thumbs ska göras. Adressen och nyckeln till tjänsten finns på pluginens egen sida i Jellyfin
function settingsPage(view) {
  const form = el('form', 'settings'); let gone = false;
  form.innerHTML = `
    <h2>Backdrops</h2>
    <div class="box">
      <label><span>Ljusstyrka<small>Bilder som inte passar hamnar sist bland förslagen. Backdrops som redan är valda byts inte.</small></span>
        <select name="light"><option value="dark">Hellre mörka</option><option value="none">Ingen preferens</option><option value="bright">Hellre ljusa</option></select></label>
    </div>
    <h2>Logotyper</h2>
    <div class="box">
      <label><span>Färg<small>Gäller huvudlogotypen. De två för mörk och ljus bakgrund är alltid enfärgade.</small></span><select name="colour"><option value="few">Hellre med få färger</option><option value="none">Ingen preferens</option><option value="mono">Hellre enfärgade</option></select></label>
      <label><span>Form</span><select name="shape"><option value="wide">Hellre breda</option><option value="none">Ingen preferens</option><option value="tall">Hellre höga</option></select></label>
      <label><span>Minsta bredd i pixlar<small>Räcker om bredden eller höjden når upp.</small></span><input type="number" name="minWidth" min="0" max="4000" step="50"></label>
      <label><span>Minsta höjd i pixlar</span><input type="number" name="minHeight" min="0" max="4000" step="10"></label>
    </div>
    <h2>Thumbs</h2>
    <div class="box">
      <label><span>Generera thumbs<small>Av backdropen och logotypen, till titlar som är klara. Börjar gälla för biblioteket vid nästa skanning. Thumbs som byts ut sparas och kommer tillbaka om du ändrar dig.</small></span>
        <select name="thumbs"><option value="off">Av</option><option value="missing">Fyll saknade</option><option value="prefer">Föredra genererade</option></select></label>
      <label><span>Backdrop i thumben<small>En annan är titelns nästa backdrop. Finns bara en används den.</small></span>
        <select name="thumbBackdrop"><option value="chosen">Den valda</option><option value="other">Hellre en annan</option></select></label>
    </div>
    <h2>Anslutning</h2>
    <div class="box"><div><span>Adress och nyckel<small>Ställs in på pluginens sida i Jellyfin.</small></span></div></div>`;
  view.append(form);
  if (parent !== window) form.querySelector('.box > div').append(button('Öppna', () => parent.postMessage({ keyArtLab: 'settings' }, location.origin)));
  const fill = s => { form.colour.value = s.colour; form.shape.value = s.shape; form.minWidth.value = s.minWidth; form.minHeight.value = s.minHeight; };
  const fillThumbs = s => { form.thumbs.value = s.mode; form.thumbBackdrop.value = s.backdrop; };
  form.onsubmit = e => e.preventDefault();
  form.onchange = async e => {
    try {
      if (e.target === form.light) {
        const r = await post('api/backdrops/settings', { light: form.light.value });
        form.light.value = r.light; prepPictures.clear();
        toast(r.ready ? 'Sparat, förslagen är uppdaterade' : 'Sparat, men media-image-matcher svarar inte eller behöver uppdateras'); return;
      }
      if (e.target === form.thumbs || e.target === form.thumbBackdrop) { fillThumbs(await post('api/thumbs/settings', { mode: form.thumbs.value, backdrop: form.thumbBackdrop.value })); toast('Sparat, gäller från nästa skanning'); return; }
      const r = await post('api/logos/settings', { colour: form.colour.value, shape: form.shape.value, minWidth: form.minWidth.valueAsNumber || 0, minHeight: form.minHeight.valueAsNumber || 0 });
      if (r.settings || r.shape) fill(r.settings || r);
      prepared.clear(); await loadTitles(); toast('Sparat, förslagen är uppdaterade');
    } catch (e) { failed(e); }
  };
  api('api/logos').then(r => { if (!gone) fill(r.settings); }).catch(failed);
  api('api/backdrops/settings').then(r => { if (!gone) form.light.value = r.light; }).catch(failed);
  api('api/thumbs').then(r => { if (!gone) fillThumbs(r); }).catch(failed);
  return { tab: 'settings', leave() { gone = true; } };
}
