# Key Art Lab – Jellyfin plugin

Automatically filters and picks textless backdrops for films, shows and seasons, and generates smart masks and
backgrounds for clients that show them. (Called Backdrop Picker before 0.5.0. The assembly, the GUID, the routes under
`/BackdropPicker` and the zip's name are the same as before, because saved settings and clients depend on them. Where a
library had the old image fetcher ticked, the plugin puts in the new name when Jellyfin starts.)

Thin plugin for Jellyfin 12.4. All image logic stays in the picker backend (`../server.js`);
the plugin only asks `/plugin/*` (see `../PLUGIN-API.md`) and hands the answer to Jellyfin.

- **Image fetcher "Key Art Lab"** for Movie, Series and Season: backdrops in the picker's
  order (falling `CommunityRating`, language-neutral), plus a fallback season poster.
  The count follows the library's backdrop limit for the item's type.
- **After an update** of a film or show (20 s debounce): with *Fill with other sources* off,
  backdrops beyond the picker's are removed; then the backend checks backdrop 0 (`/plugin/check`).
- **New media**: when a film, show or season is added, the plugin waits until Jellyfin's first metadata
  fetch is done (60 s without updates) and asks `/plugin/new`; the backend then picks and writes the
  backdrops at once instead of at the nightly run (new shows also get their seasons filled). Items without
  a TMDB id yet are tried again after the next update, for up to a day. Hidden setting `PickForNewItems`
  (on by default) in the plugin's XML config turns it off. Their masks are made right after.
- **Masks for clients**: any signed-in user may ask for the finished backdrop and the blurred screen background
  (JSON and statuses: `../PLUGIN-API.md`). `GET /BackdropPicker/Masks`, `GET /BackdropPicker/Mask/{itemId}?tag=` and
  `GET /BackdropPicker/Mask/{itemId}/{image|mask|<layer>}?tag=&v=&width=`,
  both with `fade`, `shift`, `placement` and `layout` for other variants of the picture. `GET /BackdropPicker/Recipe` gives the
  recipe the backgrounds are baked with, for clients that bake one themselves when there is no finished one. With `v` (the answer's `version`) the
  pictures may be cached forever. 503 with `not-configured`, `backend-error` or `backend-down` when the backend can't answer.
- **Logos for clients**: `GET /BackdropPicker/Logo/{itemId}` says which logos a film or show has, and
  `GET /BackdropPicker/Logo/{itemId}/{main|dark|light}?v=` sends one: the title's own, which may have colours, or a one-tone version
  for dark or for light backgrounds. Answers and statuses as for the masks.
- **Scheduled task** "Pick textless backdrops" (daily 03:00): starts `/api/run` and follows it.
- **Scheduled task** "Generate masks and backgrounds" (daily 04:00): starts `/api/masks/run` and follows it. Makes
  what is missing or was made with older rules, and after that the backend makes the thumbs, if they are turned on. If the backend is restarted meanwhile (an update), the task
  asks it to go on with the rest. Stopping the task stops the backend too; the next run goes on from there.
- **Backdrop order** (`BackdropOrder.cs`): Jellyfin 12.4 stores no order for a title's backdrops, so after a save or a
  restart another one than the first can be shown. At startup, and a few seconds after a film, show or season is saved,
  the plugin puts them back in the order of their files. It does so in Jellyfin's database, with the title's rows only
  trading contents. Only files that Jellyfin has named itself (`backdrop`, `backdrop1` …, or `fanart`) are touched.
- **Dashboard page "Key Art Lab"** (admins only; the address and key are on the plugin's settings page): the picker's own UI (`../ui`) in the
  dashboard. The plugin passes the UI's requests (`/`, `/api/*`, `/img/*`, `/poster/*`) on to the
  backend with the key, so the browser never needs port 3030. An iframe can't send Jellyfin's auth
  header, so the page first asks `POST /BackdropPicker/Ui/Session` (admin) for a random token that is
  part of the UI's path (`/BackdropPicker/Ui/<token>/`, valid 12 hours, kept in memory).
- **Settings page**: backend URL, key, *Fill with other sources*, and a status box with backend
  health and library settings that need attention.

## Setup

1. Backend: on Ronja, `sh install.sh` in the repo (`/mnt/user/appdata/backdrop-picker/service`) creates
   the container and sets `PICKER_KEY` if it is missing. It also installs this plugin and restarts
   Jellyfin, but only when `VERSION` is newer than the version Jellyfin already has (from the
   repository or an earlier run), so both ways can be used side by side.
2. Dashboard → Plugins → Repositories → add
   `https://github.com/perlingon/media-backdrop-picker/releases/latest/download/manifest.json`.
   Then install "Key Art Lab" from the catalog and restart Jellyfin. Jellyfin offers updates
   from the same repository. (Manual install still works: unzip `BackdropPicker_<version>.zip` into a
   folder `BackdropPicker_<version>` in Jellyfin's plugins folder. Remove a manually installed
   folder before installing from the repository.)
3. Dashboard → Plugins → Key Art Lab: backend URL and key.
4. Each library → Manage library: under Image fetchers for Movies, Shows and Seasons, tick
   "Key Art Lab" and move it first. Seasons: keep Primary on with TheMovieDb ticked.

## Build and release

`sh package.sh` (needs the .NET 10 SDK) → `dist/BackdropPicker_<version>.zip`.

To publish a version, bump `VERSION` (and the changelog line in `package.sh`) and merge to main.
The *Plugin* workflow then creates the release `plugin-v<version>` with the zip and a
`manifest.json` (`manifest.py`) that lists the new version first and all earlier ones after it.
A version that is already released is not published again.
