'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveStreams, resultCache } = require('../lib/pipeline');

const INFO = {
  imdbId: 'tt1342967',
  name: 'Vincenzo',
  names: ['Vincenzo'],
  aliases: [],
  year: 2021,
  tmdbId: '',
  type: 'series',
  videos: [
    { season: 1, episode: 1 }, { season: 1, episode: 2 }, { season: 1, episode: 3 },
  ],
  source: 'cinemeta',
};

function fakeSource(overrides = {}) {
  return {
    key: 'fake',
    label: 'Fake',
    supportsMovies: true,
    search: async () => [{ title: 'Vincenzo', year: 2021, ref: 'vincenzo' }],
    resolve: async (cands, want) => ([
      { url: 'https://cdn.example.com/a/720p/master.m3u8', quality: '720p', server: 'Filemoon', matchTitle: 'Vincenzo', matchedSeason: want.season, matchedEpisode: want.episode, headers: { Referer: 'https://x' } },
      { url: 'https://cdn.example.com/a/480p/master.m3u8', quality: '480p', server: 'Vidoza', matchTitle: 'Vincenzo', matchedSeason: want.season, matchedEpisode: want.episode },
      { url: 'https://cdn.example.com/a/movie.mp4', quality: '1080p', server: 'MixDrop', matchTitle: 'Vincenzo', matchedSeason: want.season, matchedEpisode: want.episode },
      { url: 'https://cdn.example.com/a/720p/master.m3u8', quality: '720p', server: 'Duplicado', matchTitle: 'Vincenzo', matchedSeason: want.season, matchedEpisode: want.episode },
    ]),
    ...overrides,
  };
}

const infoProvider = async () => INFO;

test('resolveStreams: coincide, solo HLS, sin duplicados, mejor calidad primero', async () => {
  resultCache.clear();
  const res = await resolveStreams({
    id: 'tt1342967:1:3', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider, sources: [fakeSource()],
  });
  assert.equal(res.ok, true);
  assert.equal(res.streams.length, 2);
  assert.equal(res.streams[0].quality, '720p');
  assert.equal(res.streams[0].server, 'Filemoon');
  assert.equal(res.streams[1].quality, '480p');
  assert.equal(res.streams[0].matchedEpisode, 3);
  assert.equal(res.streams[0].matchTitle, 'Vincenzo');
  assert.equal(res.info.name, 'Vincenzo');
  assert.ok(res.ms >= 0);
});

test('resolveStreams: sin coincidencias devuelve [] y motivo', async () => {
  const source = fakeSource({
    search: async () => [
      { title: 'La casa de papel', year: 2017 },
      { title: 'Sense8', year: 2015 },
    ],
  });
  const res = await resolveStreams({
    id: 'tt1342967:1:1', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider, sources: [source],
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.streams, []);
  assert.equal(res.reason, 'sin coincidencias en las webs');
  assert.equal(res.search.length, 1); // solo se probó la primera consulta
});

test('resolveStreams: si la 1ª consulta no da nada, prueba la siguiente', async () => {
  const queries = [];
  const source = fakeSource({
    search: async (q) => {
      queries.push(q);
      // El alias "Binsenjo" no existe en la web; el título original sí.
      return q === 'Vincenzo' ? [{ title: 'Vincenzo', year: 2021, ref: 'v' }] : [];
    },
  });
  const info = {
    ...INFO,
    name: 'Vincenzo',
    names: ['Vincenzo', 'Binsenjo'],
    aliases: ['Binsenjo'],
  };
  const res = await resolveStreams({
    id: 'tt1342967:1:2', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider: async () => info, sources: [source],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(queries, ['Binsenjo', 'Vincenzo']);
  assert.equal(res.search.length, 2);
  assert.equal(res.search[1].picked[0].title, 'Vincenzo');
});

test('resolveStreams: si la ficha no da HLS, prueba la siguiente consulta', async () => {
  const queries = [];
  const source = fakeSource({
    search: async (q) => {
      queries.push(q);
      return [{ title: q, year: 2021, ref: q }];
    },
    resolve: async (cands) => (cands[0].ref === 'Vincenzo'
      ? [{ url: 'https://x.com/ok.m3u8', quality: 'Auto', matchTitle: 'Vincenzo', matchedSeason: 1, matchedEpisode: 1 }]
      : []),
  });
  const info = { ...INFO, names: ['Vincenzo', 'Binsenjo'], aliases: ['Binsenjo'] };
  const res = await resolveStreams({
    id: 'tt1342967:1:1', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider: async () => info, sources: [source],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(queries, ['Binsenjo', 'Vincenzo']);
  assert.equal(res.search.length, 2);
  assert.equal(res.sources.length, 2); // se intentaron ambas fichas
  assert.equal(res.streams.length, 1);
});

test('resolveStreams: películas solo usan fuentes que las soportan', async () => {
  const used = [];
  const movieSource = fakeSource({ key: 's1', resolve: async () => { used.push('s1'); return [{ url: 'https://x.com/m.m3u8', quality: 'Auto' }]; } });
  const seriesOnly = fakeSource({ key: 's2', supportsMovies: false, resolve: async () => { used.push('s2'); return []; } });
  const res = await resolveStreams({
    id: 'tt1234567', type: 'movie', fresh: true, budgetMs: 20000,
    infoProvider: async () => ({ ...INFO, type: 'movie', videos: [] }),
    sources: [movieSource, seriesOnly],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(used, ['s1']);
  assert.equal(res.want.movie, true);
  assert.equal(res.streams.length, 1);
});

test('resolveStreams: pasa el episodio absoluto a las fuentes', async () => {
  let seen = null;
  const source = fakeSource({
    resolve: async (cands, want, ctx) => {
      seen = { cands: cands.length, want, absolute: ctx.absolute };
      return [{ url: 'https://x.com/a.m3u8', quality: 'Auto' }];
    },
  });
  const videos = [];
  for (let s = 1; s <= 2; s++) for (let e = 1; e <= 8; e++) videos.push({ season: s, episode: e });
  await resolveStreams({
    id: 'tt1342967:2:3', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider: async () => ({ ...INFO, videos }),
    sources: [source],
  });
  assert.deepEqual(seen.want, { movie: false, season: 2, episode: 3 });
  assert.equal(seen.absolute, 11);
  assert.equal(seen.cands, 1);
});

test('resolveStreams: solo MP4 ⇒ []', async () => {
  const source = fakeSource({
    resolve: async () => [{ url: 'https://x.com/a.mp4', quality: '1080p' }],
  });
  const res = await resolveStreams({
    id: 'tt1342967:1:1', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider, sources: [source],
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.streams, []);
});

test('resolveStreams: ID inválido no toca la red', async () => {
  const res = await resolveStreams({ id: 'kd:dyt:x', type: 'series', infoProvider, sources: [fakeSource()] });
  assert.equal(res.ok, false);
  assert.deepEqual(res.streams, []);
  assert.match(res.reason, /ID no soportado/);
});

test('resolveStreams: fallo de IMDb devuelve []', async () => {
  const res = await resolveStreams({
    id: 'tt9999999:1:1', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider: async () => { throw new Error('404'); },
    sources: [fakeSource()],
  });
  assert.equal(res.ok, false);
  assert.match(res.reason, /IMDb/);
});

test('resolveStreams: cachea resultados con streams', async () => {
  resultCache.clear();
  let calls = 0;
  const source = fakeSource({
    search: async () => { calls++; return [{ title: 'Vincenzo', year: 2021, ref: 'v' }]; },
  });
  const args = {
    id: 'tt1342967:1:2', type: 'series', budgetMs: 20000,
    infoProvider, sources: [source],
  };
  const first = await resolveStreams(args);
  const second = await resolveStreams(args);
  assert.equal(first.cached, undefined);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
});
