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
| `GET /plugin/masks` | Alla färdiga masker (se Masker) |
| `GET /plugin/recipe` | Receptet för skärmbakgrunden (`background.json` från media-image-matcher) |
| `GET /plugin/mask/:itemId?tag=&fade=&shift=&placement=&layout=` | Beslutet och skärmbakgrunden för en backdrop |
| `GET /plugin/mask/:itemId/{image,mask,<lager>}?tag=&width=&fade=&shift=&placement=&layout=` | En av bilderna |
| `GET /plugin/logo/:itemId` | Vilka logotyper en film eller serie har (se Tre logotyper) |
| `GET /plugin/logo/:itemId/{main,dark,light}?v=` | En av dem |

## UI:t via Jellyfin

Pluginens dashboardsida visar UI:t (filerna i `ui/`, som servern sätter ihop till en sida) via Jellyfin och skickar UI:ts anrop (`/`, `/api/*`, `/img/*`,
`/poster/*`) vidare hit med `X-Picker-Key`. Därför använder UI:t relativa sökvägar (`api/…`, inte `/api/…`).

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

Därefter köas masker för titelns backdrops (och säsongernas), även när väljaren inget valde och Jellyfins egen bild
ligger kvar.

`status`: `started`, `busy` (jobb pågår redan), `noid` (inget TMDB-id än, pluginen försöker igen vid nästa
uppdatering), `has-choice` (val finns redan eller markerad klar), `skipped`, `unsupported`, `unknown-item`.

## Kontroll (`/plugin/check`)

Som `backdrop-watchdog.js` för en titel: jämför backdrop 0 med sparat val via matcherns `/dupes`
och delar "redan kontrollerad"-filen `backdrop-watchdog.json`. Vid avvikelse tillämpas valet igen,
utom för titlar som markerats klara utan override.

## Masker (`/plugin/mask`)

För klienter som visar backdropen maskad ovanpå en suddig skärmbakgrund. media-image-matcher räknar (`POST /mask`,
fältens betydelse står i dess `backdrop_mask/README.md`), backdrop-picker köar, sparar och lämnar ut. Bilderna i
mediaservern ändras aldrig.

`tag` är mediaserverns bildtagg för backdropen. Finns svaret:

```json
{ "itemId": "…", "tag": "…", "version": "1.1.1-1a2b3c4d", "rules": 1, "render": 1, "recipe": 1,
  "mirror": true, "shift": 0, "fill": "none", "fadeRight": false, "solidLeft": false, "solidRight": false,
  "widths": [1280, 1920],
  "background": { "layers": [{ "name": "tiles", "blend": [["overlay", 1]] }],
                  "screen": { "left": 0.24, "top": 0, "width": 0.69, "height": 0.74 },
                  "picture": { "left": 0.54, "top": 0, "width": 0.41, "height": 0.44 },
                  "edges": { "left": "#101010" }, "client": { } } }
```

- `image` är backdropen färdig: speglad, flyttad och maskad. `width` ger närmaste bredd uppåt.
- `<lager>` är namnen i `background.layers`, i dag `tiles` och `main`. `background.picture` är platsen på lagren där `image` ska ligga;
  klienten skalar och beskär lagren därefter.
- `version` byts när bilden räknats om, också när receptet skickats med Push i backdrop-config så att just den bakgrunden ändrats. Skicka den som `v` till bilderna, så kan de cachas för alltid.
- `"outdated": true` finns med när bilden ännu inte räknats om med det nuvarande receptet eller reglerna. Lagren är då gamla: en klient som kan baka bakgrunden själv gör det så länge, med receptet från `GET /plugin/recipe`, och frågar igen senare.
- Annars `{ "status": … }`: `queued` (räknas nu, fråga igen), `stale` (taggen gäller inte längre), `unsupported` (inte
  16:9, för liten eller fel sorts titel), `failed` (försöks igen efter 10 minuter), `off`.

`fade`, `shift`, `placement` och `layout` väljer en annan variant av samma bild. Skicka samma värden till bilderna som till beslutet:

| Parameter | Värden | Vad |
|---|---|---|
| `fade` | `left,bottom` (standard), `left,right,bottom`, `none`; med `placement=center` bara `left,right`, som då är standard | Sidorna som tonas ut. Ordningen spelar ingen roll |
| `shift` | `auto` (standard), `none` | Om bilden får flyttas |
| `placement` | `right` (standard), `center` | Var i layouten bilden ligger |
| `layout` | ett namn i receptets `client.layouts`, som `home` eller `screensaver` | Layouten som bakgrunden är till |

Skicka gärna `layout` alltid. De flesta layouter delar bakgrund, och då är svaret detsamma som utan `layout`. Har layouten en egen i
receptets `backgrounds` får klienten den, med egen `version`. Lagren kan då heta något annat, så hämta dem som står i `background.layers`.
Ett namn som inte finns i receptet ger den gemensamma bakgrunden. `center` utan `layout` betyder `screensaver`.

Värden som inte finns eller inte är gjorda än ger 400 med `{ "status": "bad-request", "error": … }`. `fade` i svaret är sidorna som tonats, och saknas
i äldre svar, som alltid är `left,bottom`. Speglingen är densamma i alla varianter utom `center`, som aldrig speglas. En variant räknas för hela biblioteket först när en
klient har frågat efter den, och städas bort när ingen gjort det på 60 dagar. Tills den finns är svaret `queued`, och klienten kan använda
standardvarianten så länge.

`placement=center` är för en bild mitt på en skärm som är bredare än bilden. Bilden fyller höjden, och svaret har två fält till:

- `offset`: hur långt klienten flyttar bilden från skärmens mitt, i andelar av bildens bredd, positivt åt höger. Räknat för en 21:9-skärm.
- `solid`: `{ "left" | "right": "#rrggbb" }`, sidor som är en enda färg. Klienten fortsätter färgen från bilden till skärmens kant.

Lagret heter då `sides`. `background.edges` är för den vanliga placeringen och behövs inte.

`/plugin/recipe` är `background.json` från media-image-matchers `GET /recipe`, för klienter som bakar bakgrunden själva när
ingen färdig finns, så att det finns ett enda recept. `ETag` är `"recipe-<version>-<hash av innehållet>"`, så att det som skickas med Push i backdrop-config når klienterna utan att numret höjs. Hålls i högst 5 minuter; 503 om matchern aldrig svarat.

`/plugin/masks` svarar `{ rules, ready, mirrored }` med taggar, så att klienten i förväg vet vilka bilder som är speglade.
En titel med egen thumb speglas inte, eftersom korten visar thumben. Thumbs som backdrop-picker gjort räknas inte som egna:
de ritas på den redan speglade backdropen, så en klient ska aldrig spegla en thumb.

Köas när en klient frågar, när backdrop-picker skrivit nya bilder, när en ny titel lagts till, och av den schemalagda
uppgiften "Generate masks and backgrounds" i Jellyfin (allt som saknas eller har en äldre version av reglerna).

backdrop-picker frågar matchern var tionde sekund om receptet. När det skickats med Push i backdrop-config räknas de bakgrunder om som ändrats,
i hela biblioteket och direkt. Den gamla bilden lämnas ut tills den nya är klar, och bilder som en klient frågar efter går först.
`GET /api/masks` visar hur långt det kommit: `pass`, och `follows` med receptet (`content`) och när allt blev klart (`ready`, annars null).
Nattkörningen (`/api/run`) går inte längre igenom hela biblioteket efter masker, det gör uppgiften.
`POST /api/masks/run` startar en genomgång, `POST /api/masks/stop` lämnar resten till nästa gång och `GET /api/masks`
visar läget, med genomgången i `pass`: `{ at, running, total, done, failed, stopped, error }`. Sparas i
`DATA_DIR/masks/` och städas när bilden inte längre används.

## Tre logotyper (`/plugin/logo`)

`{ "itemId", "main": { version } | null, "dark": { version, width, height } | null, "light": samma | null }`

- `main` är titelns huvudlogotyp, den som ligger i mediaservern. Den kan ha färg. För detaljsidor och stora posters.
- `dark` ska ligga på mörk bakgrund (logotypen är ljus) och `light` på ljus. De har en ton och är till för små storlekar och för
  att bakas in i bilder. PNG utan tom kant.
- `dark` och `light` görs av huvudlogotypen om den är i gråskala eller en enda färg utan skugga, annars av den bästa sådana på samma
  språk eller med samma text. Finns ingen är båda `null`: använd `main`.
- Skicka `version` som `v`, så kan bilden cachas för alltid. För säsonger och avsnitt frågar man med seriens id.

De görs när en logotyp sökts, valts eller ångrats, i skanningen och när någon frågar. De sparas i `DATA_DIR/logos/baked/` och rör
aldrig mediaservern. Reglerna står i `bakeable` i `logos.js`.

## Slumpade bilder (`/api/samples`)

För demosidan i media-image-matcher. `GET /api/samples?groups=movie,season&count=24` ger slumpade titlar jämnt fördelade
på grupperna `movie`, `animated-movie`, `series`, `animated-series`, `season` och `episode`:
`[{ id, type, tag, name, title, logo, group }]`. `title` är seriens namn för säsonger och avsnitt, och `logo` är `{ id, tag }` (seriens för
säsonger och avsnitt) eller `null`. `GET /api/samples/:id/:type?tag=` är bilden i original, med `w=200` en liten. Logotypen hämtas
med `logo.id`, typen `Logo` och `logo.tag`.

## Önskad ljusstyrka

`GET` och `POST /api/backdrops/settings` – `{ "light": "none" | "dark" | "bright" }`, `none` från början. Med `dark` hamnar ljusa bilder
efter de andra, med `bright` mycket mörka. Ingen bild väljs bort, och en egen vald bild, avsnittsbilder och säsongsbilder behandlas som förut.
Gäller nya val; det som redan är valt byts inte. Svaret på `POST` har också `ready`: `false` om media-image-matcher saknar
`POST /light`, och då påverkas ordningen inte. Gränserna kan ändras med `LIGHT_MAX` (0.65) och `LIGHT_MIN` (0.25), där 0 är svart och 1 vitt.

Bilder med en ljus ram av en enda färg, som på en affisch, hamnar alltid allra sist, även med `none`. Mörka ramar påverkar inte ordningen.
Gränsen kan ändras med `FRAME_MIN` (0.8). Kräver att media-image-matcher svarar med `frame` i `POST /light`.

## Logotyper (`/api/logos`)

Förslag på titellogotyper. Sökningen skriver inget till mediaservern, det gör bara `take` och `undo` nedan. Kräver `POST /logo`,
`/logo/crop` och `/logo/bake` i media-image-matcher.

- `GET /api/logos` – inställningar, läget för sökningen och en rad per titel (`status`: `change`, `new`, `same` eller `none`)
- `POST /api/logos/run`, `/stop` – söker efter logotyper för titlar som saknar svar, eller vars svar är äldre än 30 dagar
- `POST /api/logos/settings` – `{ colour: few|none|mono, shape: wide|none|tall, minWidth, minHeight }`. Förslagen väljs om direkt, utan ny sökning
- `GET /api/logos/:id` – alla kandidater i ordning, med varför någon valts bort. `POST` söker igen

- `GET /api/logos/:id/crop/:key` – en av kandidaterna utan tom kant, som PNG. Det är den filen som sparas

Titlarna i Översikt och Förslag:

- `GET /api/titles` – varje titels läge: `state` är `new` (nytt logotypförslag), `help` (ingen bild dög), `wait` (inte skannad) eller `done`
- `POST /api/title/:id/take` – `{ logo, backdrop }`, båda valfria. `logo` är en kandidats `key`, `null` för ingen logotyp eller `"current"`.
  `backdrop` är en TMDB-sökväg, en URL eller `"auto"`. Den gamla logotypen sparas i `DATA_DIR/logos/backup/`, och titeln blir klar
- `POST /api/title/:id/undo` – tillbaka till det som gällde före `take`. `POST /api/title/:id/later` lägger titeln sist i Förslag
- `POST /api/scan`, `DELETE`, `GET` – startar, stoppar och följer backdrops till nya titlar, sedan logotyper, enfärgade logotyper, masker och thumbs
- `POST /api/preview` `{ path }` – masken och bakgrunden för en bild som inte ligger i mediaservern. `GET /api/mask/:id?tag=` för den som gör det

`/plugin/check` lägger också tillbaka en vald logotyp om mediaservern har bytt eller tagit bort den.

Svaren sparas i `DATA_DIR/logos/`. Reglerna för valet står i `logos.js`.

## Thumbs

`thumbs.js` låter media-image-matcher (`POST /thumb`) rita en 16:9-bild av backdropen och logotypen (den enfärgade om den finns) och sparar den som titelns
Thumb i Jellyfin. Bara filmer och serier som är klara i Översikt och har en logotyp får en. Den görs om när backdropen,
logotypen, speglingen eller reglerna ändras.

- `GET /api/thumbs` svarar `{ mode, backdrop, made, job }`. `POST /api/thumbs/settings` med
  `{ "mode": "off" | "missing" | "prefer", "backdrop": "chosen" | "other" }`. `other` är titelns andra backdrop, om den har fler än en.
- Läget säger hur det ska vara: `off` (från början) ger inga genererade, `missing` bara där en thumb saknas, `prefer` även i
  stället för andra. Byts läget kommer de gamla tillbaka där det behövs. För hela biblioteket sker det vid nästa skanning, eller efter
  uppgiften "Generate masks and backgrounds".
- Thumben som byts ut sparas i `DATA_DIR/thumbs/backup/`. Ångra på titeln lägger tillbaka den.
- `POST /api/title/:id/take` tar även `"thumb": "made" | "kept" | { "url" }`: den genererade, den som fanns (också ingen alls), eller en av dem som hittats (`/thumb/found` nedan). Valet går
  före läget och sparas i `DATA_DIR/thumbs/choices.json` tills titeln ångras.
- `GET /api/logos/:id/tone/<nyckel eller current>/{dark,light}` – den enfärgade logotypen som den blir om kandidaten väljs. 404 om ingen går att göra.
- `GET /api/title/:id/thumb` svarar `{ kept, ours, gets, other }`: finns det en som inte är vår, är det vår som används nu, och vilken titeln får om ingen väljer. Är en som hittats sparad finns även dess `url`.
- `GET /api/title/:id/thumb/found` svarar `{ found: [{ url, thumb, provider, lang }] }`: färdiga thumbs från TMDB (backdrops med text) och Fanart, bäst först: rätt språk, sedan flest röster.
  `…/thumb/kept` är den bilden och `…/thumb/made?logo=<nyckel eller current>&backdrop=<sökväg>` den genererade så som den blir med de valen.

## Adaptern

All kontakt med mediaservern går via `adapters/` (`MediaServerAdapter`, se `adapters/adapter.js`).
`MEDIA_SERVER=jellyfin` är standard och enda implementationen än så länge.

## Nya miljövariabler

- `PICKER_KEY` – delad nyckel (krävs för `/plugin/*`)
- `MEDIA_SERVER` – `jellyfin` (standard)
- `RANKED_MAX` – hur många rangordnade bilder som sparas per titel (30)
- `MASKS` – `0` stänger av maskerna
- `DEVICE_NAME` – enhetsnamn i Jellyfins auth-header (`picker`)

## Engångsjobb: återställ val för titlar markerade som klara

Titlar som markerats klara utan sparat val skulle annars få `unknown` och tappa sina godkända bilder
vid "Replace all images". Jobbet matchar Jellyfins nuvarande backdrops mot kandidaterna via matcherns
`/dupes` och sparar träffarna i state. Bilderna i Jellyfin rörs inte.

- `POST /api/recover-reviewed` – torrkörning (skriver inget)
- `POST /api/recover-reviewed?apply=1` – skriver träffarna till `textless-backdrops-state.json`
- `GET /api/recover-reviewed` – status, `matched` och `unmatched` (med orsak)

En titel räknas som matchad bara om backdrop 0 hittas bland kandidaterna.
