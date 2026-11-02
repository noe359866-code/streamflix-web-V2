'use strict';

/**
 * IDs externos de Stremio -> IMDb. Todo con fetch inyectado, sin red real.
 * Sin esta traducción, los catálogos de anime (Kitsu/MAL/AniList) y TMDB
 * nunca llegan al addon y Stremio muestra "sin streams".
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const ids = require('../lib/stremioIds');

const KITSU_META = {
  meta: {
    id: 'kitsu:1', name: 'Cowboy Bebop', year: '1998-1999', type: 'series',
    videos: [
      { id: 'kitsu:1:1', season: 1, episode: 1, imdb_id: 'tt0213338', imdbSeason: 1, imdbEpisode: 1 },
      { id: 'kitsu:1:5', season: 1, episode: 5, imdb_id: 'tt0213338', imdbSeason: 1, imdbEpisode: 5 },
    ],
  },
};
const TMDB_META = {
  meta: {
    id: 'tmdb:1396', imdb_id: 'tt0903747', name: 'Breaking Bad', type: 'series',
    videos: [{ id: 'tt0903747:1:2', season: 1, episode: 2 }],
  },
};

function respond(json, ok = true, status = 200) {
  return async () => ({ ok, status, json: async () => json });
}

function mockFetch(map) {
  const calls = [];
  return {
    calls,
    fn: async (url) => {
      calls.push(String(url));
      for (const [needle, payload] of Object.entries(map)) {
        if (String(url).includes(needle)) return respond(payload)();
      }
      throw new Error(`URL no simulada: ${url}`);
    },
  };
}

test('parse: IMDb con y sin episodio', () => {
  assert.deepEqual(ids.parse('tt6751668'), {
    provider: 'tt', key: 'tt6751668', season: null, episode: null, isEpisode: false,
  });
  assert.deepEqual(ids.parse('tt13433812:2:5'), {
    provider: 'tt', key: 'tt13433812', season: 2, episode: 5, isEpisode: true,
  });
  assert.equal(ids.parse('kd:dyt:times'), null);
  assert.equal(ids.parse(''), null);
});

test('parse: IDs de anime y TMDB/TVDB', () => {
  assert.deepEqual(ids.parse('kitsu:1:5'), {
    provider: 'kitsu', key: '1', season: 1, episode: 5, isEpisode: true,
  });
  assert.deepEqual(ids.parse('mal:30831:2'), {
    provider: 'mal', key: '30831', season: 1, episode: 2, isEpisode: true,
  });
  assert.deepEqual(ids.parse('tmdb:65844:1:2'), {
    provider: 'tmdb', key: '65844', season: 1, episode: 2, isEpisode: true,
  });
  assert.equal(ids.parse('tvdb:81189:1:1').provider, 'tvdb');
  assert.equal(ids.parse('kitsu:abc'), null);
  assert.equal(ids.parse('https://x.com/tt123'), null);
});

test('normalizeId: un tt… pasa sin hacer red', async () => {
  ids.cache.clear();
  const { fn, calls } = mockFetch({});
  const out = await ids.normalizeId('tt13433812:1:3', 'series', { fetchFn: fn });
  assert.equal(out.id, 'tt13433812:1:3');
  assert.equal(out.type, 'series');
  assert.equal(calls.length, 0);
});

test('normalizeId: kitsu:1:5 -> tt0213338:1:5 y type anime -> series', async () => {
  ids.cache.clear();
  const { fn, calls } = mockFetch({ 'anime-kitsu.strem.fun/meta': KITSU_META });
  const out = await ids.normalizeId('kitsu:1:5', 'anime', { fetchFn: fn });
  assert.ok(out, 'debe resolverse');
  assert.equal(out.id, 'tt0213338:1:5');
  assert.equal(out.type, 'series');
  assert.equal(out.provider, 'kitsu');
  assert.ok(calls[0].includes('kitsu%3A1.json'));
});

test('normalizeId: video.id con tt…:T:E se usa directamente', async () => {
  ids.cache.clear();
  const { fn } = mockFetch({ 'tmdb-addon': TMDB_META });
  const out = await ids.normalizeId('tmdb:1396:1:2', 'series', { fetchFn: fn });
  assert.equal(out.id, 'tt0903747:1:2');
  assert.equal(out.type, 'series');
});

test('normalizeId: película de TMDB conserva type movie', async () => {
  ids.cache.clear();
  const meta = { meta: { id: 'tmdb:278', imdb_id: 'tt0111161', name: 'The Shawshank Redemption', type: 'movie' } };
  const { fn } = mockFetch({ 'tmdb-addon': meta });
  const out = await ids.normalizeId('tmdb:278', 'movie', { fetchFn: fn });
  assert.equal(out.id, 'tt0111161');
  assert.equal(out.type, 'movie');
});

test('normalizeId: sin imdb_id en el meta cae a la búsqueda de Cinemeta', async () => {
  ids.cache.clear();
  const meta = { meta: { id: 'kitsu:99', name: 'Serie Inventada', type: 'series', videos: [] } };
  const search = { metas: [{ id: 'tt9999999', name: 'Serie Inventada' }] };
  const { fn, calls } = mockFetch({
    'anime-kitsu.strem.fun/meta': meta,
    '/catalog/': search,
  });
  const out = await ids.normalizeId('kitsu:99', 'series', { fetchFn: fn });
  assert.ok(out);
  assert.equal(out.id, 'tt9999999');
  assert.ok(calls.some((u) => u.includes('search=Serie%20Inventada')));
});

test('normalizeId: con episodio y solo título, compone tt…:T:E', async () => {
  ids.cache.clear();
  const meta = { meta: { id: 'kitsu:99', name: 'Serie Inventada', type: 'series', videos: [] } };
  const search = { metas: [{ id: 'tt9999999', name: 'Serie Inventada' }] };
  const { fn } = mockFetch({ 'anime-kitsu.strem.fun/meta': meta, '/catalog/': search });
  const out = await ids.normalizeId('kitsu:99:3', 'anime', { fetchFn: fn });
  assert.equal(out.id, 'tt9999999:1:3');
});

test('normalizeId: si todo falla devuelve null (el addon responde streams: [])', async () => {
  ids.cache.clear();
  const fn = async () => { throw new Error('red caída'); };
  const out = await ids.normalizeId('kitsu:1:1', 'series', { fetchFn: fn });
  assert.equal(out, null);
});

test('normalizeId: cachea la traducción 24 h', async () => {
  ids.cache.clear();
  const { fn, calls } = mockFetch({ 'anime-kitsu.strem.fun/meta': KITSU_META });
  const a = await ids.normalizeId('kitsu:1:5', 'series', { fetchFn: fn });
  const afterFirst = calls.length;
  assert.ok(afterFirst >= 1, 'la primera llamada consulta los metadatos');
  const b = await ids.normalizeId('kitsu:1:5', 'series', { fetchFn: fn });
  assert.deepEqual(a, b);
  assert.equal(calls.length, afterFirst, 'la segunda llamada no vuelve a la red');
});
