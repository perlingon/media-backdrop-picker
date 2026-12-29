// Hur ljusa backdrops användaren helst vill ha. media-image-matcher mäter ljusheten (POST /light), den här filen avgör
// vilka bilder som hamnar efter de andra. Ingen bild väljs bort: finns bara ljusa bilder används en sådan ändå.
//
// DATA_DIR/backdrops/settings.json  { light }: none = ingen preferens, dark = ljusa bilder sist, bright = mycket mörka sist
const fs = require('fs');
const path = require('path');

const PREFER = ['none', 'dark', 'bright'];
const LIGHT_MAX = parseFloat(process.env.LIGHT_MAX || '0.65');      // ljusare än så är en ljus bild (0 = svart, 1 = vitt)
const LIGHT_MIN = parseFloat(process.env.LIGHT_MIN || '0.25');      // mörkare än så är en mycket mörk bild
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
    for (const [u, v] of Object.entries((await r.json()).light || {})) if (typeof v === 'number') known.set(u, v);
  }
  return {
    /** { url: 0..1 } för de bilder som gick att mäta. Tomt utan preferens, då behövs inget anrop */
    async of(urls) {
      if (light === 'none') return {};
      const need = [...new Set(urls)].filter(u => !known.has(u)).slice(0, MAX), key = need.join('|');
      if (need.length) {
        if (!asking.has(key)) asking.set(key, ask(need).catch(e => log.error('ljusstyrka', e.message)).finally(() => asking.delete(key)));
        await asking.get(key);
      }
      return Object.fromEntries(urls.filter(u => known.has(u)).map(u => [u, known.get(u)]));
    },
    /** 1 om bilden ska hamna efter de andra, annars 0. En bild som inte är mätt räknas som en vanlig */
    last: v => v == null ? 0 : (light === 'dark' && v > LIGHT_MAX) || (light === 'bright' && v < LIGHT_MIN) ? 1 : 0,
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
