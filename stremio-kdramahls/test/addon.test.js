'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { manifest, parseVideoId, parseMetaId, toStream } = require('../addon');

test('manifiesto válido para Stremio', () => {
  assert.equal(manifest.id, 'com.streamflix.kdramahls');
  assert.deepEqual(manifest.types, ['series']);
  assert.ok(manifest.resources.includes('catalog'));
  assert.ok(manifest.resources.includes('meta'));
  assert.ok(manifest.resources.includes('stream'));
  assert.deepEqual(manifest.idPrefixes, ['kd:']);
  const ids = manifest.catalogs.map((c) => c.id);
  assert.deepEqual(ids, ['kd-dyt-kdrama', 'kd-dyt-emision', 'kd-search']);
  const search = manifest.catalogs.find((c) => c.id === 'kd-search');
  assert.equal(search.extra[0].name, 'search');
  assert.equal(search.extra[0].isRequired, true);
});

test('parseVideoId: las 3 fuentes', () => {
  assert.deepEqual(parseVideoId('kd:dyt:times-sub-espanol:1:3'),
    { src: 'dyt', slug: 'times-sub-espanol', season: 1, episode: 3, metaId: 'kd:dyt:times-sub-espanol' });
  assert.deepEqual(parseVideoId('kd:dfx:mi-drama:2:10'),
    { src: 'dfx', slug: 'mi-drama', season: 2, episode: 10, metaId: 'kd:dfx:mi-drama' });
  assert.deepEqual(parseVideoId('kd:ala:232766:1:mercy-for-none-sub-espanol:7'),
    { src: 'ala', tmdbId: '232766', season: 1, slug: 'mercy-for-none-sub-espanol', episode: 7, metaId: 'kd:ala:232766:1:mercy-for-none-sub-espanol' });
  assert.equal(parseVideoId('tt1234'), null);
  assert.equal(parseVideoId('kd:dyt:xx'), null);
});

test('parseMetaId: las 3 fuentes', () => {
  assert.deepEqual(parseMetaId('kd:dyt:times-sub-espanol'), { src: 'dyt', slug: 'times-sub-espanol' });
  assert.deepEqual(parseMetaId('kd:dfx:mi-drama'), { src: 'dfx', slug: 'mi-drama' });
  assert.deepEqual(parseMetaId('kd:ala:232766:1:mercy-for-none-sub-espanol'),
    { src: 'ala', tmdbId: '232766', season: 1, slug: 'mercy-for-none-sub-espanol' });
});

test('toStream: forma HLS con headers + notWebReady', () => {
  const s = toStream({
    url: 'https://cdn.x.com/hls/master.m3u8?token=1',
    server: 'Filemoon',
    quality: '720p',
    headers: { Referer: 'https://filemoon.sx/e/a', Origin: 'https://filemoon.sx' },
    subtitles: [{ url: 'https://cdn.x.com/es.vtt', lang: 'spa', label: 'Español' }],
    audio: 'Sub Español',
    source: 'DoramasYT',
    slug: 'times-sub-espanol',
    episode: 3,
  });
  assert.equal(s.url, 'https://cdn.x.com/hls/master.m3u8?token=1');
  assert.equal(s.name, 'KDrama HLS');
  assert.ok(s.title.includes('Filemoon'));
  assert.ok(s.title.includes('720p'));
  assert.equal(s.behaviorHints.notWebReady, true);
  assert.equal(s.behaviorHints.proxyHeaders.request.Referer, 'https://filemoon.sx/e/a');
  assert.equal(s.subtitles.length, 1);
  assert.equal(s.subtitles[0].lang, 'spa');
});
