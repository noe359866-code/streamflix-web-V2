'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const provider = require('../lib/unlimplay');
const pipeline = require('../lib/pipeline');
test('UnlimPlay: rutas de película y episodio TMDB', () => {
  assert.equal(provider.embedUrl({ tmdbId: '550', movie: true }), 'https://unlimplay.com/play/embed/movie/550');
  assert.equal(provider.embedUrl({ tmdbId: '1396', season: 2, episode: 3 }), 'https://unlimplay.com/play/embed/tv/1396?season=2&episode=3');
  assert.equal(provider.embedUrl({ tmdbId: 'tt0903747' }), '');
  assert.equal(provider.getStreams({}).length, 0);
});
test('selección pública: no permite reactivar proveedores retirados por entorno', () => {
  assert.equal(pipeline.SELECTABLE_SOURCES.length, 13);
  assert.ok(!pipeline.SELECTABLE_SOURCES.some(s => s.key === 'chx' || s.key === 'e69'));
  assert.deepEqual(pipeline.effectiveSources(undefined, false).map(s => s.key), ['fpy', ...pipeline.DORAMA_SOURCES.map(s => s.key)]);
});
test('UnlimPlay: extrae HLS a través del adaptador compartido', async () => {
  const streams = await pipeline.UNLIMPLAY.resolveByTmdbId('550', { movie: true }, {
    scrapeEmbeds: true,
    fetchPage: async () => ({ body: '<video src="https://cdn.example.com/movie.m3u8"></video>', url: 'https://unlimplay.com/play/embed/movie/550' }),
  });
  assert.ok(streams.some(s => s.url === 'https://cdn.example.com/movie.m3u8'));
});
