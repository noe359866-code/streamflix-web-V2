'use strict';

/**
 * El presupuesto de la primera respuesta.
 *
 * Stremio descarta la lista de un addon que tarda demasiado: cuando eso pasa,
 * el usuario ve "no hay enlaces" aunque /debug (45 s) sí los encuentre. Por eso
 * el pipeline debe devolver lo que tenga al agotar el presupuesto y marcar
 * `truncated` para que el addon complete la caché por detrás.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const pipeline = require('../lib/pipeline');

const INFO = {
  imdbId: 'tt0133093', name: 'The Matrix', names: ['The Matrix'],
  aliases: [], year: 1999, tmdbId: '603', type: 'movie', videos: [], source: 'cinemeta',
};

const HLS = 'https://cdn.example.com/matrix/master.m3u8';

function infoProvider() {
  return Promise.resolve(INFO);
}

/**
 * Los timeouts internos del pipeline usan `unref()` (para no impedir que el
 * proceso termine). En un test no hay servidor escuchando, así que el bucle de
 * eventos se quedaría vacío mientras esperamos: este latido lo mantiene vivo.
 */
function keepAlive() {
  const t = setInterval(() => {}, 500);
  return () => clearInterval(t);
}

test('pipeline: con presupuesto corto responde a tiempo y marca truncated', async () => {
  // Una fuente que nunca contesta no puede arrastrar la respuesta entera.
  const slow = {
    key: 'slow', label: 'Slow', supportsMovies: true,
    search: async () => [{ title: 'The Matrix', year: 1999, ref: 'x' }],
    resolve: () => new Promise(() => {}),
  };
  const fast = {
    key: 'fast', label: 'Fast', supportsMovies: true,
    search: async () => [{ title: 'The Matrix', year: 1999, ref: 'y' }],
    resolve: async () => [{ url: HLS, quality: '1080p', server: 'Uno' }],
  };
  pipeline.resultCache.clear();
  const stop = keepAlive();
  const t0 = Date.now();
  const out = await pipeline.resolveStreams({
    id: 'tt0133093', type: 'movie', fresh: true, budgetMs: 6000,
    infoProvider, sources: [slow, fast],
  });
  const ms = Date.now() - t0;
  stop();
  try {
    assert.ok(ms < 9000, `respondió en ${ms} ms; el techo son 6 s + margen`);
    assert.equal(out.ok, true, 'lo que sí llegó se entrega');
    assert.ok(out.streams.some((s) => s.url === HLS));
    assert.equal(out.truncated, true, 'queda trabajo pendiente para la caché');
  } finally {
    pipeline.resultCache.clear();
  }
});

test('pipeline: si todo responde rápido no se marca truncated', async () => {
  const quick = {
    key: 'quick', label: 'Quick', supportsMovies: true,
    search: async () => [{ title: 'The Matrix', year: 1999, ref: 'z' }],
    resolve: async () => [{ url: HLS, quality: '720p', server: 'Dos' }],
  };
  pipeline.resultCache.clear();
  const stop = keepAlive();
  const out = await pipeline.resolveStreams({
    id: 'tt0133093', type: 'movie', fresh: true, budgetMs: 6000,
    infoProvider, sources: [quick],
  });
  stop();
  try {
    assert.equal(out.truncated, false);
  } finally {
    pipeline.resultCache.clear();
  }
});
