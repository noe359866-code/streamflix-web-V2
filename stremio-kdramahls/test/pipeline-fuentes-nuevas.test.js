'use strict';

// Estos tests comprueban el formato clásico con proxyHeaders de Stremio.
process.env.HYDRA_RELAY = '0';

/**
 * Cableado de las fuentes nuevas (Mundo Donghua, PelisPedia, AnimeD23) en el
 * pipeline completo: búsqueda -> emparejamiento -> ficha -> episodio ->
 * streams, y formato final del addon.
 *
 * Los módulos se parchean ANTES de cargar el pipeline (los adaptadores guardan
 * la referencia a sus funciones), así que el test no sale a la red.
 */

process.env.VERIFY_HLS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');

const mdh = require('../lib/mundodonghua');
const ppd = require('../lib/pelispedia');
const ad23 = require('../lib/animed23');

const INFO = {
  imdbId: 'tt1342967',
  name: 'Vincenzo',
  names: ['Vincenzo'],
  aliases: [],
  year: 2021,
  tmdbId: '',
  type: 'series',
  videos: [{ season: 1, episode: 1 }, { season: 1, episode: 2 }],
  source: 'cinemeta',
};

const MOVIE_INFO = {
  ...INFO,
  imdbId: 'tt6751668',
  name: 'Parasite',
  names: ['Parasite'],
  type: 'movie',
  videos: [],
};

// --- Mundo Donghua: serie con HLS + MP4 directo ----------------------------
mdh.searchShows = async () => [
  { title: 'Vincenzo', ref: 'vincenzo', kind: 'series', poster: 'https://x/p.jpg' },
];
const mdhMeta = {
  title: 'Vincenzo',
  url: 'https://www.mundodonghua.com/donghua/vincenzo',
  episodes: [
    { season: 1, episode: 1, url: 'https://www.mundodonghua.com/ver/vincenzo/1' },
    { season: 1, episode: 2, url: 'https://www.mundodonghua.com/ver/vincenzo/2' },
  ],
};
mdh.getMeta = async () => mdhMeta;
const mdhStreams = [];
mdhStreams.diag = { site: 'mdh' };
mdhStreams.push(
  { url: 'https://cdn.example.com/vincenzo/e2/master.m3u8', quality: '1080p', server: 'StreamWish' },
  { kind: 'video', url: 'https://cdn.example.com/vincenzo/e2.mp4', quality: '720p', server: 'Espejo' }
);
mdh.getStreams = async () => mdhStreams;

// --- PelisPedia: película con iframe resuelto a HLS -----------------------
ppd.searchShows = async () => [
  { title: 'Parasite', ref: 'https://pelispedia.is/pelicula/parasite/', kind: 'movie' },
];
ppd.getMeta = async () => ({ title: 'Parasite', url: 'https://pelispedia.is/pelicula/parasite/', episodes: [] });
const ppdStreams = [];
ppdStreams.diag = { site: 'ppd' };
ppdStreams.push({ url: 'https://fastream.test/hls/master.m3u8', quality: '720p', audio: 'Latino' });
ppd.getStreams = async () => ppdStreams;

// --- AnimeD23: ficha de "serie" usada como película -----------------------
ad23.searchShows = async () => [
  { title: 'Parasite', ref: 'https://animed23.com/anime/parasite/', kind: 'series' },
];
ad23.getMeta = async () => ({
  title: 'Parasite',
  url: 'https://animed23.com/anime/parasite/',
  episodes: [{ season: 1, episode: 1, url: 'https://animed23.com/capitulo/parasite-ep-1/' }],
});
const ad23Streams = [];
ad23Streams.diag = { site: 'ad23' };
ad23Streams.push(
  { url: 'https://bysesukior.test/hls/1080/master.m3u8', quality: '1080p', audio: 'Latino' },
  { kind: 'video', url: 'https://videos.example.com/parasite.webm', quality: '720p', audio: 'Latino' }
);
ad23.getStreams = async () => ad23Streams;

const pipeline = require('../lib/pipeline');
const { toStream } = require('../addon');

test('pipeline: Mundo Donghua entra por búsqueda y marca episodio y match', async () => {
  pipeline.resultCache.clear();
  const res = await pipeline.resolveStreams({
    id: 'tt1342967:1:2', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider: async () => INFO,
    sources: [pipeline.MUNDODONGHUA],
  });
  assert.equal(res.ok, true);
  assert.equal(res.streams.length, 2);
  const hls = res.streams.find((r) => /\.m3u8$/.test(r.url));
  const mp4 = res.streams.find((r) => /\.mp4$/.test(r.url));
  assert.ok(hls && mp4);
  assert.equal(hls.quality, '1080p');
  assert.equal(mp4.kind, 'video', 'el MP4 se normaliza aunque la fuente no lo marque');
  assert.equal(hls.matchedEpisode, 2);
  assert.equal(hls.matchTitle, 'Vincenzo');
  assert.equal(res.sources[0].source, 'mdh');
  assert.equal(res.sources[0].count, 2);
});

test('pipeline: PelisPedia resuelve la película con su idioma', async () => {
  pipeline.resultCache.clear();
  const res = await pipeline.resolveStreams({
    id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
    infoProvider: async () => MOVIE_INFO,
    sources: [pipeline.PELISPEDIA],
  });
  assert.equal(res.ok, true);
  assert.equal(res.streams.length, 1);
  assert.equal(res.streams[0].url, 'https://fastream.test/hls/master.m3u8');
  assert.equal(res.streams[0].audio, 'Latino');
  assert.equal(res.streams[0].matchedEpisode, null, 'una película no lleva E0');
});

test('pipeline: AnimeD23 acepta una ficha de serie cuando se pide una película', async () => {
  pipeline.resultCache.clear();
  const res = await pipeline.resolveStreams({
    id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
    infoProvider: async () => MOVIE_INFO,
    sources: [pipeline.ANIMED23],
  });
  assert.equal(res.ok, true);
  assert.equal(res.streams.length, 2);
  const webm = res.streams.find((r) => /\.webm$/.test(r.url));
  assert.equal(webm.kind, 'video');
  assert.equal(webm.audio, 'Latino');
});

test('addon: los enlaces de las fuentes nuevas se etiquetan sin nombrarlas', async () => {
  pipeline.resultCache.clear();
  const res = await pipeline.resolveStreams({
    id: 'tt1342967:1:1', type: 'series', fresh: true, budgetMs: 20000,
    infoProvider: async () => INFO,
    sources: [pipeline.MUNDODONGHUA],
  });
  const streams = res.streams.map((r, i) => toStream(r, i));
  assert.equal(streams.length, 2);
  for (const s of streams) assert.equal(s.name, 'Hydra');
  const hls = streams.find((s) => s.title.includes('HLS'));
  const mp4 = streams.find((s) => s.title.includes('MP4'));
  assert.ok(hls.behaviorHints.proxyHeaders, 'los HLS llevan proxyHeaders');
  assert.equal(mp4.behaviorHints.proxyHeaders, undefined);
  assert.equal(mp4.behaviorHints.notWebReady, false);
  const text = streams.map((s) => `${s.title} ${s.description}`).join(' ');
  for (const name of ['MundoDonghua', 'PelisPedia', 'AnimeD23', 'Mundo Donghua']) {
    assert.equal(text.includes(name), false, `no debe nombrar ${name}`);
  }
});
