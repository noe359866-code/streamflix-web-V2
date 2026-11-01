'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { manifest, parseImdbId, toStream, ADDON_ID } = require('../addon');

test('manifiesto: solo stream, sin catálogo, IDs de IMDb', () => {
  assert.equal(manifest.id, ADDON_ID);
  assert.equal(manifest.id, 'com.streamflix.kdramahls');
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.types, ['movie', 'series']);
  assert.deepEqual(manifest.idPrefixes, ['tt']);
  assert.deepEqual(manifest.catalogs, []);
  assert.equal(manifest.resources.includes('catalog'), false);
  assert.equal(manifest.resources.includes('meta'), false);
});

test('parseImdbId: película y episodio', () => {
  assert.deepEqual(parseImdbId('tt1342967'), {
    imdbId: 'tt1342967', season: null, episode: null, isEpisode: false,
  });
  assert.deepEqual(parseImdbId('tt1342967:2:5'), {
    imdbId: 'tt1342967', season: 2, episode: 5, isEpisode: true,
  });
  assert.equal(parseImdbId('kd:dyt:times'), null);
  assert.equal(parseImdbId('tt12'), null);
  assert.equal(parseImdbId(''), null);
  assert.equal(parseImdbId(null), null);
});

test('toStream: HLS con etiquetas, headers y notWebReady', () => {
  const s = toStream({
    url: 'https://cdn.x.com/hls/master.m3u8?token=1',
    server: 'Filemoon',
    quality: '720p',
    headers: { Referer: 'https://filemoon.sx/e/a', Origin: 'https://filemoon.sx' },
    subtitles: [{ url: 'https://cdn.x.com/es.vtt', lang: 'spa', label: 'Español' }],
    audio: 'Sub Español',
    source: 'DoramasYT',
    matchTitle: 'Vincenzo',
    matchedSeason: 1,
    matchedEpisode: 3,
  });
  assert.equal(s.url, 'https://cdn.x.com/hls/master.m3u8?token=1');
  assert.equal(s.name, 'K-Drama HLS');
  assert.ok(s.title.includes('Filemoon'));
  assert.ok(s.title.includes('720p'));
  assert.ok(s.title.includes('DoramasYT'));
  assert.ok(s.title.includes('E3'));
  assert.ok(s.description.includes('Vincenzo'));
  assert.equal(s.behaviorHints.notWebReady, true);
  assert.equal(s.behaviorHints.proxyHeaders.request.Referer, 'https://filemoon.sx/e/a');
  assert.equal(s.behaviorHints.proxyHeaders.request['User-Agent'], 'Mozilla/5.0');
  assert.ok(s.behaviorHints.filename.endsWith('.m3u8'));
  assert.equal(s.subtitles.length, 1);
  assert.equal(s.subtitles[0].lang, 'spa');
});

test('toStream: temporada > 1 se muestra como TnEm', () => {
  const s = toStream({
    url: 'https://cdn.x.com/a.m3u8',
    server: 'Lulu',
    quality: '1080p',
    matchTitle: 'Serie',
    matchedSeason: 2,
    matchedEpisode: 7,
  });
  assert.ok(s.title.includes('T2E7'));
});
