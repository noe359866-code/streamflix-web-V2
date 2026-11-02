'use strict';

// Estos tests comprueban el formato clásico con proxyHeaders de Stremio.
process.env.HYDRA_RELAY = '0';

/**
 * FacilitoPlay: proveedor de reproductor embebido (sin HLS). Según su
 * documentación no hay enlaces directos, así que el módulo NO debe hacer red.
 *
 * v3.10.0: está ACTIVA por defecto, pero el pipeline la entrega como
 * `kind: 'external'` (se abre en el navegador), no como iframe. Los tests que
 * comprueban el iframe activan `HYDRA_EMBEDS=1` solo para depurar.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const fpy = require('../lib/facilitoplay');
const pipeline = require('../lib/pipeline');
const { toStream } = require('../addon');

const INFO = {
  imdbId: 'tt6751668', name: 'Parasite', names: ['Parasite'], aliases: [],
  year: 2019, tmdbId: '496243', type: 'movie', videos: [], source: 'cinemeta',
};

const HLS = 'https://cdn.example.com/otro/master.m3u8';

/** Activa los embeds solo durante `fn` y restaura el entorno. */
async function withEmbeds(fn) {
  const original = process.env.HYDRA_EMBEDS;
  process.env.HYDRA_EMBEDS = '1';
  pipeline.resultCache.clear();
  try {
    return await fn();
  } finally {
    if (original === undefined) delete process.env.HYDRA_EMBEDS;
    else process.env.HYDRA_EMBEDS = original;
    pipeline.resultCache.clear();
  }
}

test('facilitoplay: construye las tres rutas documentadas con el ID de TMDB', () => {
  assert.equal(fpy.embedUrl({ tmdbId: '27205', movie: true }), 'https://facilitoplay.com/e/pelicula/27205');
  assert.equal(fpy.embedUrl({ tmdbId: '1396', season: 1, episode: 1 }), 'https://facilitoplay.com/e/serie/1396/1/1');
  assert.equal(fpy.embedUrl({ tmdbId: '1429', season: 2, episode: 7, anime: true }), 'https://facilitoplay.com/e/anime/1429/2/7');
  assert.equal(fpy.embedUrl({ tmdbId: '' }), '');
  assert.equal(fpy.embedUrl({ tmdbId: 'abc' }), '');
});

test('facilitoplay: base y opciones de personalización configurables', () => {
  const keys = ['FACILITOPLAY_BASE', 'FACILITOPLAY_COLOR', 'FACILITOPLAY_FONDO', 'FACILITOPLAY_IMAGEN'];
  const before = keys.map((k) => process.env[k]);
  process.env.FACILITOPLAY_BASE = 'https://mirror.example.org/';
  process.env.FACILITOPLAY_COLOR = '#e50914';
  process.env.FACILITOPLAY_FONDO = '000';
  process.env.FACILITOPLAY_IMAGEN = '0';
  try {
    const url = fpy.embedUrl({ tmdbId: 27205, movie: true });
    assert.ok(url.startsWith('https://mirror.example.org/e/pelicula/27205?'));
    assert.match(url, /color=e50914/);
    assert.match(url, /fondo=000/);
    assert.match(url, /imagen=0/);
  } finally {
    keys.forEach((k, i) => {
      if (before[i] === undefined) delete process.env[k];
      else process.env[k] = before[i];
    });
  }
  assert.equal(fpy.optionsQuery(), '');
});

test('facilitoplay: getStreams devuelve un embed y NO hace peticiones de red', () => {
  const orig = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error('no debe hacer red'); };
  try {
    const list = fpy.getStreams({ tmdbId: '496243', movie: true });
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, 'iframe');
    assert.equal(list[0].externalUrl, 'https://facilitoplay.com/e/pelicula/496243');
    assert.equal(list[0].source, 'FacilitoPlay');
    assert.equal(list[0].url, undefined, 'no finge ser un .m3u8');
    assert.equal(calls, 0, 'prohibido scrapear/precargar el reproductor');
    assert.deepEqual(fpy.getStreams({}), []);
  } finally {
    global.fetch = orig;
  }
});

test('pipeline: por defecto FacilitoPlay se entrega como enlace externo, sin iframe', async () => {
  pipeline.resultCache.clear();
  let called = 0;
  const spy = {
    ...pipeline.FACILITOPLAY,
    resolveByTmdbId: async (...args) => {
      called += 1;
      return pipeline.FACILITOPLAY.resolveByTmdbId(...args);
    },
  };
  try {
    const out = await pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO, sources: [spy],
    });
    assert.equal(pipeline.embedsEnabled(), false);
    assert.equal(called, 1, 'v3.10.0: todas las fuentes se consultan');
    assert.equal(out.ok, true);
    assert.equal(out.streams.length, 1);
    assert.equal(out.streams[0].kind, 'external');
    assert.match(out.streams[0].externalUrl, /\/e\/pelicula\/496243$/);
    assert.equal(out.streams[0].url, undefined, 'no finge ser un .m3u8');
  } finally {
    pipeline.resultCache.clear();
  }
});

test('pipeline: FacilitoPlay está registrada como fuente directa por TMDB', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'fpy');
  assert.ok(src, 'falta la fuente fpy');
  assert.equal(src.label, 'FacilitoPlay');
  assert.equal(src.supportsMovies, true);
  assert.equal(src.skipSearch, true);
  assert.equal(src.directMovies, true);
  assert.equal(src.directAlways, true);
  assert.equal(typeof src.resolveByTmdbId, 'function');
});

test('pipeline: con HYDRA_EMBEDS=1 el iframe llega como stream externalUrl', async () => {
  pipeline.resultCache.clear();
  try {
    const out = await withEmbeds(() => pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO, sources: [pipeline.FACILITOPLAY],
    }));
    assert.equal(out.ok, true, 'un embed también cuenta como stream');
    assert.equal(out.streams.length, 1);
    assert.equal(out.streams[0].kind, 'iframe');
    assert.match(out.streams[0].externalUrl, /\/e\/pelicula\/496243$/);
    assert.equal(out.search.length, 0, 'no busca por título');
    assert.ok(out.sources.some((s) => s.direct && s.query === 'tmdb:496243'));
  } finally {
    pipeline.resultCache.clear();
  }
});

test('pipeline: el embed va detrás de los HLS cuando otra fuente responde', async () => {
  pipeline.resultCache.clear();
  const other = {
    key: 'fake', label: 'Fake', supportsMovies: true,
    search: async () => [{ title: 'Parasite', year: 2019, ref: 'p' }],
    resolve: async () => [{ url: HLS, quality: '1080p', server: 'Otro' }],
  };
  try {
    const out = await withEmbeds(() => pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO, sources: [other, pipeline.FACILITOPLAY],
    }));
    assert.equal(out.ok, true);
    assert.equal(out.streams.length, 2);
    assert.equal(out.streams[0].url, HLS);
    assert.equal(out.streams[1].kind, 'iframe');
  } finally {
    pipeline.resultCache.clear();
  }
});

test('pipeline: el embed sobrevive al límite de streams cuando sobran HLS', async () => {
  pipeline.resultCache.clear();
  const many = {
    key: 'many', label: 'Many', supportsMovies: true,
    search: async () => [{ title: 'Parasite', year: 2019, ref: 'p' }],
    resolve: async () => Array.from({ length: 14 }, (_, i) => ({
      url: `https://cdn.example.com/s${i}/master.m3u8`,
      quality: '720p', server: `Otro ${i}`,
    })),
  };
  try {
    const out = await withEmbeds(() => pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO, sources: [many, pipeline.FACILITOPLAY],
    }));
    assert.ok(out.streams.length <= pipeline.MAX_STREAMS, 'se mantiene el límite de Stremio');
    assert.equal(out.streams.length, 15, `14 HLS + 1 embed entran en el tope de ${pipeline.MAX_STREAMS}`);
    assert.equal(out.streams.filter((s) => s.kind === 'iframe').length, 1,
      'el reproductor embebido conserva su hueco');
    assert.equal(out.streams.at(-1).kind, 'iframe');
  } finally {
    pipeline.resultCache.clear();
  }
});

test('addon: toStream emite externalUrl y no url para el embed', () => {
  const st = toStream({
    kind: 'iframe',
    externalUrl: 'https://facilitoplay.com/e/serie/1396/1/1',
    source: 'FacilitoPlay',
    server: 'FacilitoPlay',
    audio: 'Latino',
    quality: 'Auto',
    matchedSeason: 1,
    matchedEpisode: 1,
    matchTitle: 'Breaking Bad',
  });
  assert.equal(st.url, undefined);
  assert.equal(st.externalUrl, 'https://facilitoplay.com/e/serie/1396/1/1');
  assert.match(st.title, /Hydra/);
  assert.match(st.title, /Reproductor embebido/);
  assert.doesNotMatch(st.title, /FacilitoPlay/);
  assert.equal(st.behaviorHints.proxyHeaders, undefined, 'no hay .m3u8 que proxear');
  assert.equal(st.behaviorHints.notWebReady, true);
});

test('addon: el enlace externo por defecto se abre en el navegador, no en iframe', () => {
  const st = toStream({
    kind: 'external',
    externalUrl: 'https://facilitoplay.com/e/serie/1396/1/1',
    source: 'FacilitoPlay',
    server: 'FacilitoPlay',
    audio: 'Latino',
    quality: 'Auto',
    matchTitle: 'Breaking Bad',
  });
  assert.equal(st.url, undefined);
  assert.equal(st.externalUrl, 'https://facilitoplay.com/e/serie/1396/1/1');
  assert.equal(st.external, true, 'pista para la web: abrir pestaña, no iframe');
  assert.match(st.title, /Abrir en el navegador/);
  assert.doesNotMatch(st.title, /FacilitoPlay/);
  assert.equal(st.behaviorHints.proxyHeaders, undefined);
  assert.equal(st.behaviorHints.notWebReady, true);
});

test('addon: toStream sigue emitiendo HLS normal', () => {
  const st = toStream({ url: HLS, quality: '720p', audio: 'Latino', source: 'CineHax', server: 'Vimeos' });
  assert.equal(st.url, HLS);
  assert.equal(st.externalUrl, undefined);
  assert.ok(st.behaviorHints.proxyHeaders);
});
