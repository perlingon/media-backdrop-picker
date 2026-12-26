const { test } = require('node:test');
const assert = require('node:assert/strict');
const { samples } = require('../samples');

const item = (id, kind, more = {}) => ({ id, kind, name: id, seriesName: null, imageTags: {}, backdropTags: [], ...more });

test('spreads the pictures over the groups and picks the right one for each kind', async () => {
  const asked = [];
  const media = { randomItems: async q => {
    asked.push(q);
    if (q.kind === 'movie') return [item('bare', 'movie'), item('m1', 'movie', { backdropTags: ['a', 'b'], imageTags: { Logo: 'l' } }), item('m2', 'movie', { backdropTags: ['c'] }), item('m3', 'movie', { backdropTags: ['d'] })];
    if (q.kind === 'season') return [item('s1', 'season', { imageTags: { Thumb: 't' }, seriesName: 'Show', parentLogo: { id: 'show', tag: 'sl' } }), item('s2', 'season')];
    return [item('e1', 'episode', { imageTags: { Primary: 'p' }, backdropTags: ['x'] })];
  } };
  const got = await samples(media, ['animated-movie', 'season', 'episode', 'nonsense', 'season'], 6);
  assert.deepEqual(got.map(p => [p.id, p.type, p.tag, p.group]), [['m1', 'Backdrop', 'a', 'animated-movie'], ['m2', 'Backdrop', 'c', 'animated-movie'],
    ['s1', 'Thumb', 't', 'season'], ['e1', 'Primary', 'p', 'episode']]);
  assert.equal(got[2].name, 'Show: s1');
  assert.deepEqual(got.map(p => [p.title, p.logo]), [['m1', { id: 'm1', tag: 'l' }], ['m2', null], ['Show', { id: 'show', tag: 'sl' }], ['e1', null]]);
  assert.equal(asked.length, 3);
  assert.equal(asked[0].animated, true);
  assert.deepEqual(await samples(media, [''], 6), []);
});
