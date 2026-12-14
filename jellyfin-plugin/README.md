# Backdrop Picker – Jellyfin plugin

Thin plugin for Jellyfin 12.4. All image logic stays in the picker backend (`../server.js`);
the plugin only asks `/plugin/*` (see `../PLUGIN-API.md`) and hands the answer to Jellyfin.

- **Image fetcher "Backdrop Picker"** for Movie, Series and Season: backdrops in the picker's
  order (falling `CommunityRating`, language-neutral), plus a fallback season poster.
  The count follows the library's backdrop limit for the item's type.
- **After an update** of a film or show (20 s debounce): with *Fill with other sources* off,
  backdrops beyond the picker's are removed; then the backend checks backdrop 0 (`/plugin/check`).
- **Scheduled task** "Backdrop picker: nightly run" (daily 03:00): starts `/api/run` and follows it.
- **Settings page**: backend URL, key, *Fill with other sources*, and a status box with backend
  health and library settings that need attention.

## Setup

1. Backend: set `PICKER_KEY` in the container's environment.
2. Unzip `BackdropPicker_<version>.zip` into a folder `BackdropPicker_<version>` in Jellyfin's
   plugins folder and restart Jellyfin.
3. Dashboard → Plugins → Backdrop Picker: backend URL and key.
4. Each library → Manage library: under Image fetchers for Movies, Shows and Seasons, tick
   "Backdrop Picker" and move it first. Seasons: keep Primary on with TheMovieDb ticked.

## Build

`sh package.sh` (needs the .NET 10 SDK) → `dist/BackdropPicker_<version>.zip`.
