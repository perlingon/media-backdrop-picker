// Random pictures from the library, for trying out masks and backgrounds on (the demo page in media-image-matcher)
const GROUPS = {
  movie: { kind: 'movie' }, 'animated-movie': { kind: 'movie', animated: true },
  series: { kind: 'series' }, 'animated-series': { kind: 'series', animated: true },
  season: { kind: 'season' }, episode: { kind: 'episode' },
};
const MAX = 200;

/** The picture an app shows behind the title: a season without a backdrop has its thumb, an episode its own still */
function pictureOf(item) {
  if (item.kind === 'episode') return item.imageTags.Primary && { type: 'Primary', tag: item.imageTags.Primary };
  if (item.backdropTags.length) return { type: 'Backdrop', tag: item.backdropTags[0] };
  return item.kind === 'season' && item.imageTags.Thumb ? { type: 'Thumb', tag: item.imageTags.Thumb } : null;
}

/** The logo an app shows for the title, { id, tag }: seasons and episodes have their series' logo */
function logoOf(item) {
  if (['season', 'episode'].includes(item.kind)) return item.parentLogo || null;
  return item.imageTags.Logo ? { id: item.id, tag: item.imageTags.Logo } : null;
}

/** count pictures, spread evenly over the groups: [{ id, type, tag, name, title, logo, group }] */
async function samples(media, groups, count) {
  const wanted = [...new Set(groups)].filter(g => GROUPS[g]);
  if (!wanted.length) return [];
  const each = Math.ceil(Math.min(Math.max(count || 24, 1), MAX) / wanted.length);
  const found = await Promise.all(wanted.map(async group => {
    const items = await media.randomItems({ ...GROUPS[group], limit: each * 3 });      // some have no picture
    return items.map(it => ({ it, p: pictureOf(it) })).filter(x => x.p).slice(0, each)
      .map(({ it, p }) => ({ id: it.id, ...p, name: it.seriesName ? `${it.seriesName}: ${it.name}` : it.name,
        title: it.seriesName || it.name, logo: logoOf(it), group }));
  }));
  return found.flat();
}

module.exports = { samples, GROUPS };
