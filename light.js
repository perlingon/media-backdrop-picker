// Hur ljusa backdrops användaren helst vill ha. media-image-matcher mäter ljusheten (POST /light), den här filen avgör
// vilka bilder som hamnar efter de andra. Ingen bild väljs bort: finns bara ljusa bilder används en sådan ändå.
// Bilder med en ljus ram av en enda färg, som på en affisch, hamnar alltid sist, vad användaren än föredrar.
//
// DATA_DIR/backdrops/settings.json  { light }: none = ingen preferens, dark = ljusa bilder sist, bright = mycket mörka sist
const fs = require('fs');
const path = require('path');

const PREFER = ['none', 'dark', 'bright'];
const LIGHT_MAX = parseFloat(process.env.LIGHT_MAX || '0.65');      // ljusare än så är en ljus bild (0 = svart, 1 = vitt)
const LIGHT_MIN = parseFloat(process.env.LIGHT_MIN || '0.25');      // mörkare än så är en mycket mörk bild
const FRAME_MIN = parseFloat(process.env.FRAME_MIN || '0.8');      // en ram som är ljusare än så är en ljus ram
const MAX = 300;                                                   // så många mäter media-image-matcher per anrop

function createLight({ matcher, dir, log = console }) {
  const ROOT = path.join(dir, 'backdrops'), SETTINGS = path.join(ROOT, 'settings.json');
  let light = 'none';
  try { const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); if (PREFER.includes(s.light)) light = s.light; } catch {}
  const known = new Map(), asking = new Map();

  async function ask(urls) {
    const r = await fetch(matcher + '/light', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls }), signal: AbortSignal.timeout(300000) });
    if (!r.ok) throw new Error('matcher ' + r.status);
    const got = await r.json();                                      // en äldre media-image-matcher svarar utan frame
    for (const [u, v] of Object.entries(got.light || {})) if (typeof v === 'number') known.set(u, { light: v, frame: got.frame?.[u] ?? null });
  }
  return {
    /** { url: { light: 0..1, frame: ramens ljushet eller null } } för de bilder som gick att mäta */
    async of(urls) {
      const need = [...new Set(urls)].filter(u => !known.has(u)).slice(0, MAX), key = need.join('|');
      if (need.length) {
        if (!asking.has(key)) asking.set(key, ask(need).catch(e => log.error('ljusstyrka', e.message)).finally(() => asking.delete(key)));
        await asking.get(key);
      }
      return Object.fromEntries(urls.filter(u => known.has(u)).map(u => [u, known.get(u)]));
    },
    /** 0 = som vanligt, 1 = efter de andra, 2 = allra sist (ljus ram). En bild som inte är mätt räknas som en vanlig */
    last: v => v == null ? 0 : v.frame != null && v.frame >= FRAME_MIN ? 2 : (light === 'dark' && v.light > LIGHT_MAX) || (light === 'bright' && v.light < LIGHT_MIN) ? 1 : 0,
    settings: () => ({ light }),
    /** ready: kan media-image-matcher mäta ljusheten? Valet sparas även om den inte kan det än */
    async change(body) {
      if (PREFER.includes(body.light)) light = body.light;
      fs.mkdirSync(ROOT, { recursive: true });
      fs.writeFileSync(SETTINGS + '.tmp', JSON.stringify({ light })); fs.renameSync(SETTINGS + '.tmp', SETTINGS);
      const ready = light === 'none' || await fetch(matcher + '/', { signal: AbortSignal.timeout(5000) }).then(r => r.json()).then(r => !!r.light).catch(() => false);
      return { light, ready };
    },
  };
}

module.exports = { createLight };
