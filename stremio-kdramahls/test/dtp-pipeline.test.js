'use strict';

/**
 * Integración de la fuente DeTodoPelículas (dtp) con el pipeline.
 * Aquí se sustituyen las funciones del módulo por dobles: no hay red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const dtp = require('../lib/detodopeliculas');
const { resolveStreams, resultCache, DTP } = require('../lib/pipeline');

const MOVIE_INFO = {
  imdbId: 'tt10381138',
  name: 'Escalera al infierno',
  names: ['Escalera al infierno'],
  aliases: [],
  year: 2022,
  tmdbId: '',
  type: 'movie',
  videos: [],
  source: 'cinemeta',
};

const SERIES_INFO = {
  imdbId: 'tt36326691',
  name: 'Tierra de Mafia',
  names: ['Tierra de Mafia', 'MobLand'],
  aliases: [],
  year: 2025,
  tmdbId: '',
  type: 'series',
  videos: [
    { season: 1, episode: 1 }, { season: 1, episode: 2 }, { season: 1, episode: 3 },
    { season: 2, episode: 1 }, { season: 2, episode: 2 },
  ],
  source: 'cinemeta',
};

const HLS = (name = 'master') => `https://cdn.example.com/${name}.m3u8`;

function stub(overrides = {}) {
  const calls = { search: [], meta: [], streams: [] };
  const original = { searchShows: dtp.searchShows, getMeta: dtp.getMeta, getStreams: dtp.getStreams };
  dtp.searchShows = async (q) => { calls.search.push(q); return overrides.search ? overrides.search(q) : []; };
  dtp.getMeta = async (ref) => { calls.meta.push(ref); return overrides.meta ? overrides.meta(ref) : { videos: [] }; };
  dtp.getStreams = async (ref, want, opts) => {
    calls.streams.push({ ref, want, opts });
    return overrides.streams ? overrides.streams(ref, want, opts) : [];
  };
  return {
    calls,
    restore() { Object.assign(dtp, original); },
  };
}

test('dtp: película -> usa /pelicula/ y no etiqueta episodio', async () => {
  resultCache.clear();
  const s = stub({
    search: () => [{ kind: 'movie', ref: 'pelicula/escalera-al-infierno', title: 'Escalera al infierno', year: 2022 }],
    streams: () => [{
      url: HLS('movie'), quality: '1080p', server: 'Filemoon', audio: 'Latino',
      headers: { Referer: 'https://detodopeliculas.nu/pelicula/escalera-al-infierno/' },
    }],
  });
  try {
    const out = await resolveStreams({
      id: 'tt10381138', type: 'movie', sources: [DTP], infoProvider: async () => MOVIE_INFO, fresh: true,
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams.length, 1);
    assert.equal(out.streams[0].source, dtp.SOURCE);
    assert.equal(out.streams[0].matchTitle, 'Escalera al infierno');
    // episode:null evita que Stremio pinte "E0" en una película
    assert.equal(out.streams[0].matchedEpisode, null);

    assert.equal(s.calls.streams.length, 1);
    assert.equal(s.calls.streams[0].ref, 'pelicula/escalera-al-infierno');
    assert.equal(s.calls.streams[0].want.movie, true);
    assert.equal(s.calls.streams[0].want.episode, 0);
    assert.equal(s.calls.meta.length, 0, 'una película no necesita ficha');
  } finally {
    s.restore();
  }
});

test('dtp: serie -> ficha, mapeo T2E2 y etiquetas del episodio', async () => {
  resultCache.clear();
  const s = stub({
    search: () => [{ kind: 'series', ref: 'serie/tierra-de-mafiosos', title: 'Tierra de Mafia', year: 2025 }],
    meta: () => ({
      videos: [
        { season: 1, episode: 1 }, { season: 1, episode: 2 }, { season: 1, episode: 3 },
        { season: 2, episode: 1 }, { season: 2, episode: 2 },
      ],
    }),
    streams: () => [{ url: HLS('s2e2'), quality: '720p', server: 'StreamWish', audio: 'Castellano' }],
  });
  try {
    const out = await resolveStreams({
      id: 'tt36326691:2:2', type: 'series', sources: [DTP], infoProvider: async () => SERIES_INFO, fresh: true,
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams[0].matchedSeason, 2);
    assert.equal(out.streams[0].matchedEpisode, 2);
    assert.equal(s.calls.streams[0].want.movie, false);
    assert.equal(s.calls.streams[0].want.season, 2);
    assert.equal(s.calls.streams[0].want.episode, 2);
  } finally {
    s.restore();
  }
});

test('dtp: una ficha de serie no se usa para una película (y viceversa)', async () => {
  resultCache.clear();
  const s = stub({
    search: () => [{ kind: 'series', ref: 'serie/mobland', title: 'Escalera al infierno', year: 2022 }],
    streams: () => [{ url: HLS('x'), quality: '720p', server: 'Filemoon' }],
  });
  try {
    const out = await resolveStreams({
      id: 'tt10381138', type: 'movie', sources: [DTP], infoProvider: async () => MOVIE_INFO, fresh: true,
    });
    assert.equal(out.ok, false);
    assert.equal(s.calls.streams.length, 0);
    const step = out.sources[0].diag[0];
    assert.match(step.skipped, /serie/);
  } finally {
    s.restore();
  }
});

test('dtp: el bloqueo de Cloudflare se refleja en el diagnóstico', async () => {
  resultCache.clear();
  const s = stub({
    search: () => [{ kind: 'series', ref: 'serie/x', title: 'Tierra de Mafia', year: 2025 }],
    meta: () => {
      const e = new Error(dtp.challengeReason(new Error('HTTP 403')));
      e.challenge = true;
      throw e;
    },
  });
  try {
    const out = await resolveStreams({
      id: 'tt36326691:1:1', type: 'series', sources: [DTP], infoProvider: async () => SERIES_INFO, fresh: true,
    });
    assert.equal(out.ok, false);
    assert.equal(out.sources[0].diag[0].challenge, true);
    assert.match(out.sources[0].diag[0].error, /Cloudflare/);
  } finally {
    s.restore();
  }
});

test('dtp: el cortacircuitos evita reintentos cuando el sitio bloquea', () => {
  dtp.resetBreaker();
  assert.equal(dtp.breakerOpen(), false);
  dtp.tripBreaker('bloqueado de prueba');
  assert.equal(dtp.breakerOpen(), true);
  dtp.resetBreaker();
  assert.equal(dtp.breakerOpen(), false);
});
