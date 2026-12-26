// Jellyfin implementation of MediaServerAdapter (see adapter.js)

const KIND = { Movie: 'movie', Series: 'series', Season: 'season', Episode: 'episode' };
const TYPE_OF_KIND = { movie: 'Movie', series: 'Series', season: 'Season', episode: 'Episode' };

function createJellyfinAdapter({ base, token, user, client = 'backdrop-picker', device = 'picker' }) {
  if (!base) throw new Error('Jellyfin: base-URL saknas');
  const H = { Authorization: `MediaBrowser Client="${client}", Device="${device}", DeviceId="${client}", Version="1.0", Token="${token}"` };

  async function req(p, opts = {}) {
    const r = await fetch(base + p, { ...opts, headers: { ...H, ...(opts.headers || {}) } });
    if (!r.ok) throw new Error(`Jellyfin ${r.status} (${p.split('?')[0]})`);
    return r;
  }
  const json = async (p, opts) => (await req(p, opts)).json();

  const toItem = i => ({
    id: i.Id, kind: KIND[i.Type] || 'other', type: i.Type, name: i.Name, year: i.ProductionYear || null,
    providerIds: {
      tmdb: i.ProviderIds?.Tmdb || null, tvdb: i.ProviderIds?.Tvdb || null,
      tvmaze: i.ProviderIds?.TvMaze || null, imdb: i.ProviderIds?.Imdb || null,
    },
    seriesId: i.SeriesId || null, seasonNumber: i.Type === 'Season' ? (i.IndexNumber ?? 0) : (i.ParentIndexNumber ?? null),
    index: i.IndexNumber ?? null,
    imageTags: i.ImageTags || {}, backdropTags: i.BackdropImageTags || [], added: i.DateCreated || null,
  });

  async function listItems(filter = {}) {
    if (filter.seriesId) {
      const r = await json(`/Shows/${filter.seriesId}/Seasons?userId=${user}&fields=BackdropImageTags,ProviderIds`);
      return (r.Items || []).map(toItem);
    }
    const types = (filter.kinds || ['movie', 'series']).map(k => TYPE_OF_KIND[k]).filter(Boolean).join(',');
    const r = await json(`/Items?userId=${user}&includeItemTypes=${types}&recursive=true&fields=ProviderIds,DateCreated&sortBy=SortName`);
    return (r.Items || []).map(toItem);
  }

  // Titles in random order, for trying things out on. Genre names differ with the metadata language
  const ANIMATION = ['Animation', 'Animerat', 'Animerad', 'Tecknat', 'Anime'];
  async function randomItems({ kind, animated = false, limit = 50 }) {
    const q = new URLSearchParams({ userId: user, includeItemTypes: TYPE_OF_KIND[kind], recursive: 'true', sortBy: 'Random', limit, fields: 'Genres', isMissing: 'false' });
    if (animated) q.set('genres', ANIMATION.join('|'));
    const found = (await json(`/Items?${q}`)).Items || [];
    return found.filter(i => ['season', 'episode'].includes(kind) || animated === (i.Genres || []).some(g => ANIMATION.includes(g)))
      .map(i => ({ ...toItem(i), seriesName: i.SeriesName || null,
        parentLogo: i.ParentLogoImageTag ? { id: i.ParentLogoItemId || i.SeriesId, tag: i.ParentLogoImageTag } : null }));
  }

  async function getItem(itemId) {
    try { return toItem(await json(`/Users/${user}/Items/${itemId}`)); }
    catch (e) { if (/Jellyfin 404/.test(e.message)) return null; throw e; }
  }

  async function getImages(itemId, type) {
    return (await json(`/Items/${itemId}/Images`))
      .filter(i => i.ImageType === type)
      .map(i => ({ index: i.ImageIndex ?? 0, tag: i.ImageTag || '', width: i.Width || null, height: i.Height || null }))
      .sort((a, b) => a.index - b.index);
  }

  const deleteImage = (itemId, type, index) => req(`/Items/${itemId}/Images/${type}/${index}`, { method: 'DELETE' });
  /** Puts the picture there, in place of the one of that type. Jellyfin wants the bytes as base64 */
  const setImage = (itemId, type, data, contentType) =>
    req(`/Items/${itemId}/Images/${type}`, { method: 'POST', headers: { 'Content-Type': contentType }, body: data.toString('base64') });
  const addImageFromUrl = (itemId, type, url) =>
    req(`/Items/${itemId}/RemoteImages/Download?type=${type}&imageUrl=${encodeURIComponent(url)}`, { method: 'POST' });
  const moveImage = (itemId, type, index, newIndex) =>
    req(`/Items/${itemId}/Images/${type}/${index}/Index?newIndex=${newIndex}`, { method: 'POST' });

  async function remoteImages(itemId, type) {
    const r = await json(`/Items/${itemId}/RemoteImages?type=${type}&includeAllLanguages=true`);
    return (r.Images || []).filter(i => i.Url).map(i => ({
      url: i.Url, thumb: i.ThumbnailUrl || '', provider: i.ProviderName || null, language: i.Language || null,
      width: i.Width || 0, height: i.Height || 0, votes: i.VoteCount || 0, rating: i.CommunityRating || 0,
    }));
  }

  function imageUrl(itemId, type, index = 0, opts = {}) {
    const q = new URLSearchParams();
    if (opts.maxWidth) q.set('maxWidth', opts.maxWidth);
    if (opts.maxHeight) q.set('maxHeight', opts.maxHeight);
    if (opts.quality) q.set('quality', opts.quality);
    if (opts.tag) q.set('tag', opts.tag);
    const s = q.toString();
    const idx = type === 'Backdrop' || index ? `/${index}` : '';
    return `${base}/Items/${itemId}/Images/${type}${idx}${s ? '?' + s : ''}`;
  }
  const fetchImage = (itemId, type, index, opts) => fetch(imageUrl(itemId, type, index, opts), { headers: H });

  // Library backdrop limit: item -> its library (CollectionFolder ancestor) -> TypeOptions[item type] -> Backdrop limit
  let folders = null, foldersAt = 0;
  async function virtualFolders() {
    if (!folders || Date.now() - foldersAt > 10 * 60e3) { folders = await json('/Library/VirtualFolders'); foldersAt = Date.now(); }
    return folders;
  }
  /** The options of the library the item is in, or undefined */
  async function libraryOptions(itemId) {
    const [anc, vf] = await Promise.all([json(`/Items/${itemId}/Ancestors?userId=${user}`), virtualFolders()]);
    const ids = new Set((anc || []).map(a => a.Id));
    return (vf || []).find(f => ids.has(f.ItemId))?.LibraryOptions;
  }
  // The item's library decides the language of its metadata, else the server's setting ('sv')
  let serverLanguage;
  async function metadataLanguage(itemId) {
    const own = (await libraryOptions(itemId))?.PreferredMetadataLanguage;
    if (own) return own.split('-')[0];
    serverLanguage ??= ((await json('/System/Configuration')).PreferredMetadataLanguage || 'en').split('-')[0];
    return serverLanguage;
  }
  const limitCache = new Map();
  async function getBackdropLimit(itemId) {
    const hit = limitCache.get(itemId);
    if (hit && Date.now() - hit.at < 10 * 60e3) return hit.limit;
    let limit = null;
    try {
      const [item, options] = await Promise.all([getItem(itemId), libraryOptions(itemId)]);
      if (item) {
        const to = options?.TypeOptions?.find(t => t.Type === item.type);
        const io = to?.ImageOptions?.find(o => o.Type === 'Backdrop');
        if (io && Number.isFinite(io.Limit)) limit = io.Limit;
      }
    } catch (e) { console.error('backdrop-gräns', itemId, e.message); }
    limitCache.set(itemId, { at: Date.now(), limit });
    return limit;
  }

  async function ping() {
    const r = await fetch(base + '/System/Info/Public', { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { ok: false, status: r.status };
    const j = await r.json();
    return { ok: true, name: 'Jellyfin', version: j.Version || null };
  }

  return { kind: 'jellyfin', listItems, randomItems, getItem, getImages, deleteImage, setImage, addImageFromUrl, moveImage, remoteImages,
    imageUrl, fetchImage, getBackdropLimit, metadataLanguage, ping };
}

module.exports = { createJellyfinAdapter };
