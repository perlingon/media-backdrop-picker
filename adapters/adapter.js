// MediaServerAdapter: the only way the picker talks to a media server.
// The core (scoring, matcher, UI, /plugin/*) never builds server URLs itself.
//
// Image types use the server's own names ('Backdrop', 'Primary', ...).
//
// Item = {
//   id, kind: 'movie'|'series'|'season'|'episode'|'other', name, year,
//   providerIds: { tmdb?, tvdb?, tvmaze?, imdb? },
//   seriesId?, seasonNumber?,
//   imageTags?: { Primary?: tag, ... }, backdropTags?: [tag, ...], added?: ISO date
// }
// Image       = { index, tag, width?, height? }
// RemoteImage = { url, thumb, provider, language, width, height, votes, rating }
//
// Required:
//   listItems(filter)                      -> Item[]
//       filter: { kinds: ['movie','series'] } for library titles, or { seriesId } for a series' seasons
//   getItem(itemId)                        -> Item | null
//   getImages(itemId, type)                -> Image[] in server order
//   deleteImage(itemId, type, index)
//   addImageFromUrl(itemId, type, url)     -> server downloads the URL and appends it
//   getBackdropLimit(itemId)               -> number | null (library max for the item's type; null = unknown)
//   imageUrl(itemId, type, index, opts)    -> absolute URL the matcher can fetch; opts { tag, maxWidth, maxHeight, quality }
//
// Optional (a server without them just loses that feature):
//   moveImage(itemId, type, index, newIndex)
//   setImage(itemId, type, data, contentType) -> puts the bytes there in place of the image of that type (logos)
//   remoteImages(itemId, type)             -> RemoteImage[] from the server's own image providers
//   fetchImage(itemId, type, index, opts)  -> fetch Response (authenticated), for proxying to the UI
//   metadataLanguage(itemId)              -> 'sv', the language the server fetches the item's metadata in
//   ping()                                 -> { ok, name?, version? }

const REQUIRED = ['listItems', 'getItem', 'getImages', 'deleteImage', 'addImageFromUrl', 'getBackdropLimit', 'imageUrl'];

function assertAdapter(a) {
  const missing = REQUIRED.filter(k => typeof a[k] !== 'function');
  if (missing.length) throw new Error('Adaptern saknar ' + missing.join(', '));
  return a;
}

function createAdapter(kind, config) {
  switch ((kind || 'jellyfin').toLowerCase()) {
    case 'jellyfin': return assertAdapter(require('./jellyfin').createJellyfinAdapter(config));
    default: throw new Error('Okänd mediaserver: ' + kind);
  }
}

module.exports = { createAdapter, assertAdapter, REQUIRED };
