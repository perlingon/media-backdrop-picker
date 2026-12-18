# /plugin/* – yta för Jellyfin-pluginen

Alla anrop kräver headern `X-Picker-Key` med samma värde som miljövariabeln `PICKER_KEY`.
Saknas `PICKER_KEY` svarar alla `/plugin/*` med 503. Befintliga `/api/*` och UI:t är oförändrade.

| Anrop | Svar |
|---|---|
| `GET /plugin/health` | `{ ok, api, server: {ok, version}, matcher: {ok}, titles, job }` |
| `GET /plugin/backdrops/:itemId?count=N` | Väljarens N backdrops i ordning (se nedan) |
| `GET /plugin/images/:itemId?type=Primary` | Säsongsposter som reserv (bara säsonger) |
| `POST /plugin/check/:itemId` | 202; kontrollerar backdrop 0 mot sparat val i bakgrunden. `?wait` väntar på svaret, `?dry` ändrar inget |
| `GET /plugin/check/:itemId` | Senaste kontrollens resultat |
| `POST /plugin/new/:itemId` | Ny titel: väljer backdrops direkt i bakgrunden (se nedan). `{ status, kind }` |
| `GET /plugin/new/:itemId` | Resultatet av senaste jobbet för titeln |

## UI:t via Jellyfin

Pluginens dashboardsida visar `index.html` via Jellyfin och skickar UI:ts anrop (`/`, `/api/*`, `/img/*`,
`/poster/*`) vidare hit med `X-Picker-Key`. Därför använder `index.html` relativa sökvägar (`api/…`, inte `/api/…`).

## /plugin/backdrops

```json
{ "itemId": "…", "kind": "movie|series|season", "type": "Backdrop", "count": 3, "limit": null,
  "source": "state|state+ranked|override|override+ranked|season|none|unknown|unsupported",
  "images": [ { "url": "https://…", "path": "/x.jpg", "rank": 0, "width": 3840, "height": 2160, "provider": "TheMovieDb" } ] }
```

- Utan `count` används bibliotekets backdrop-gräns för objektets typ (`limit`), annars `COUNT`.
- Film/serie: sparade val (`textless-backdrops-state.json`) först, sedan resten av den sparade
  rangordningen (`ranked-backdrops.json`, skrivs vid varje tillämpning). Inga matcher-anrop.
- `override`: inget sparat val men en override finns (t.ex. nollställd av watchdogen); overriden först.
- `unknown`: väljaren har inget val än (ny titel). Tom lista, så att nästa provider tar över.
- Säsong: bilden som säsongsfyllningen valt (`season-backdrops.json`), annars tom.
- Första bilden i full storlek (`FIRST_SIZE`), övriga `EXTRA_SIZE`.

## /plugin/images?type=Primary (säsong)

Tom lista om TMDB har en säsongsposter (då vinner TMDB). Annars TVDB:s säsongsposter, annars seriens poster.
`source` är `tmdb-has-poster`, `tvdb-season`, `series-poster` eller `none`.
Svaret cachas 12 timmar per säsong.

## Ny media (`/plugin/new`)

Pluginen anropar detta när en film, serie eller säsong lagts till i Jellyfin och fått sin första metadata.
Film/serie: samma val som nattkörningen (`fullApply`), men bara om titeln behöver det, och skrivs direkt till
Jellyfin. Nya serier får även säsongerna fyllda. Säsong: seriens säsonger som saknar backdrop fylls.

`status`: `started`, `busy` (jobb pågår redan), `noid` (inget TMDB-id än, pluginen försöker igen vid nästa
uppdatering), `has-choice` (val finns redan eller markerad klar), `skipped`, `unsupported`, `unknown-item`.

## Kontroll (`/plugin/check`)

Som `backdrop-watchdog.js` för en titel: jämför backdrop 0 med sparat val via matcherns `/dupes`
och delar "redan kontrollerad"-filen `backdrop-watchdog.json`. Vid avvikelse tillämpas valet igen,
utom för titlar som markerats klara utan override.

## Adaptern

All kontakt med mediaservern går via `adapters/` (`MediaServerAdapter`, se `adapters/adapter.js`).
`MEDIA_SERVER=jellyfin` är standard och enda implementationen än så länge.

## Nya miljövariabler

- `PICKER_KEY` – delad nyckel (krävs för `/plugin/*`)
- `MEDIA_SERVER` – `jellyfin` (standard)
- `RANKED_MAX` – hur många rangordnade bilder som sparas per titel (30)
- `DEVICE_NAME` – enhetsnamn i Jellyfins auth-header (`picker`)

## Engångsjobb: återställ val för titlar markerade som klara

Titlar som markerats klara utan sparat val skulle annars få `unknown` och tappa sina godkända bilder
vid "Replace all images". Jobbet matchar Jellyfins nuvarande backdrops mot kandidaterna via matcherns
`/dupes` och sparar träffarna i state. Bilderna i Jellyfin rörs inte.

- `POST /api/recover-reviewed` – torrkörning (skriver inget)
- `POST /api/recover-reviewed?apply=1` – skriver träffarna till `textless-backdrops-state.json`
- `GET /api/recover-reviewed` – status, `matched` och `unmatched` (med orsak)

En titel räknas som matchad bara om backdrop 0 hittas bland kandidaterna.
