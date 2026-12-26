// Inställningar: hur logotyperna väljs. Adressen och nyckeln till tjänsten finns på pluginens egen sida i Jellyfin
function settingsPage(view) {
  const form = el('form', 'settings'); let gone = false;
  form.innerHTML = `
    <h2>Logotyper</h2>
    <div class="box">
      <label><span>Föredra enfärgade</span><input type="checkbox" name="mono"></label>
      <label><span>Form</span><select name="shape"><option value="wide">Hellre breda</option><option value="none">Ingen preferens</option><option value="tall">Hellre höga</option></select></label>
      <label><span>Minsta bredd i pixlar<small>Räcker om bredden eller höjden når upp.</small></span><input type="number" name="minWidth" min="0" max="4000" step="50"></label>
      <label><span>Minsta höjd i pixlar</span><input type="number" name="minHeight" min="0" max="4000" step="10"></label>
    </div>
    <h2>Anslutning</h2>
    <div class="box"><div><span>Adress och nyckel<small>Ställs in på pluginens sida i Jellyfin.</small></span></div></div>`;
  view.append(form);
  if (parent !== window) form.querySelector('.box > div').append(button('Öppna', () => parent.postMessage({ keyArtLab: 'settings' }, location.origin)));
  const fill = s => { form.mono.checked = s.mono; form.shape.value = s.shape; form.minWidth.value = s.minWidth; form.minHeight.value = s.minHeight; };
  form.onsubmit = e => e.preventDefault();
  form.onchange = async () => {
    try {
      const r = await post('api/logos/settings', { mono: form.mono.checked, shape: form.shape.value, minWidth: form.minWidth.valueAsNumber || 0, minHeight: form.minHeight.valueAsNumber || 0 });
      if (r.settings || r.shape) fill(r.settings || r);
      prepared.clear(); await loadTitles(); toast('Sparat, förslagen är uppdaterade');
    } catch (e) { failed(e); }
  };
  api('api/logos').then(r => { if (!gone) fill(r.settings); }).catch(failed);
  return { tab: 'settings', leave() { gone = true; } };
}
