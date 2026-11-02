'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
// Inyectar la red antes de cargar IMDb; este archivo tiene su propio proceso.
const http = require('../lib/http');
const urls = [];
http.getPage = async (url) => {
  urls.push(url);
  if (url.includes('cinemeta')) return { body: JSON.stringify({ meta: {
    name: 'Vincenzo', type: 'series', moviedb_id: 93405,
  } }) };
  // Suggestion no contesta: no debe retener a Cinemeta ni lanzar alias.
  return new Promise(() => {});
};
const { getTitleInfo } = require('../lib/imdb');

test('IMDb rápido: usa el primer título válido sin esperar suggestion ni alias', async () => {
  const start = Date.now();
  const info = await getTitleInfo({ imdbId: 'tt13433812', type: 'series', fast: true });
  assert.ok(Date.now() - start < 500);
  assert.equal(info.name, 'Vincenzo');
  assert.equal(info.tmdbId, '93405');
  assert.deepEqual(info.aliases, []);
  assert.equal(urls.length, 2);
});
