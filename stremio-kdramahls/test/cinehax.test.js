'use strict';

/**
 * CineHax: proveedor directo por ID de TMDB. Tests sin red: fixtures del HTML
 * de la ficha/buscador y `global.fetch` sustituido para la resolución HLS.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const chx = require('../lib/cinehax');
const pipeline = require('../lib/pipeline');

const HLS = 'https://snn.vimeos.net/cinehax/master.m3u8';

function fakeRes({ status = 200, body = '' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: { get: () => null, getSetCookie: () => [] },
    text: async () => body,
    body: { cancel: async () => {} },
  };
}

function stubFetch(handler) {
  const orig = global.fetch;
  global.fetch = handler;
  return () => { global.fetch = orig; };
}

// ---------------------------------------------------------------------------
// Rutas y parseo del HTML
// ---------------------------------------------------------------------------

test('cinehax: la ficha se construye con el ID de TMDB (película y episodio)', () => {
  assert.equal(
    chx.watchUrl({ tmdbId: '496243', movie: true }),
    'https://cinehax.com/watch/?type=movie&id=496243',
  );
  assert.equal(
    chx.watchUrl({ tmdbId: 117376, movie: false, season: 1, episode: 3 }),
    'https://cinehax.com/watch/?type=tv&id=117376&season=1&episode=3',
  );
  assert.equal(chx.watchUrl({ tmdbId: '' }), '');
  assert.equal(chx.playerPath({ tmdbId: 117376, season: 2, episode: 12 }), 'tv/117376/2/12');
});

test('cinehax: CINEHAX_BASE cambia el dominio', () => {
  const before = process.env.CINEHAX_BASE;
  process.env.CINEHAX_BASE = 'https://mirror.example.org/';
  try {
    assert.match(chx.watchUrl({ tmdbId: '1', movie: true }), /^https:\/\/mirror\.example\.org\/watch\//);
  } finally {
    if (before === undefined) delete process.env.CINEHAX_BASE;
    else process.env.CINEHAX_BASE = before;
  }
});

test('cinehax: los players de respaldo se derivan del ID', () => {
  const list = chx.fallbackPlayers({ tmdbId: '496243', movie: true });
  assert.ok(list.some((p) => p.url === 'https://videoapp.mov/e/movie/496243'));
  assert.ok(list.some((p) => p.url.includes('videoapi.la/e/movie/496243')));
  assert.equal(chx.fallbackPlayers({ tmdbId: '' }).length, 0);
});

const FICHA = `
<html><body>
  <iframe id="cx-main-iframe" data-src="https://unlimplay.com/f/embed/movie/496243"></iframe>
  <iframe id="iframe-trailer" src="https://www.youtube-nocookie.com/embed/abc"></iframe>
  <div class="server-box" data-label="">
    <button id="server-btn-1" data-url="https://unlimplay.com/f/embed/movie/496243" data-st="ok" onclick="changeiFrameurl(this)">
      <span>UNLIMPLAY</span><span>No disponible</span>
    </button>
    <button data-url="https://api.moviemaster.lat/e/movie/496243?skin=minimal&amp;autoplay=1"><span>MOVIEMASTER</span>${'<i>icono</i>'.repeat(80)}</button>
    <button data-url="https://videoapi.la/e/movie/496243?autoplay=1"><span>VIDEOAPI</span></button>
    <button data-url="https://tukiplay.com/embed/movie/496243?autoplay=1"><span>TUKIPLAY</span></button>
    <button data-url="https://facilitoplay.com/e/pelicula/496243"><span>FACILITOPLAY</span></button>
    <button data-url="https://cinehax.com/pelicula/496243-parasitos/"><span>CINEHAX</span></button>
  </div>
</body></html>`;

test('cinehax: parseServers lee los data-url, decodifica &amp; y descarta la propia ficha', () => {
  const list = chx.parseServers(FICHA, 'https://cinehax.com/pelicula/496243-parasitos/');
  assert.equal(list.length, 5, '5 servidores externos');
  assert.equal(list[0].url, 'https://unlimplay.com/f/embed/movie/496243');
  assert.equal(list[0].server, 'UNLIMPLAY');
  assert.ok(list.some((s) => s.url === 'https://api.moviemaster.lat/e/movie/496243?skin=minimal&autoplay=1'));
  assert.ok(!list.some((s) => s.url.includes('cinehax.com')), 'la propia ficha no es un player');
  assert.ok(!list.some((s) => s.url.includes('youtube')), 'el tráiler no es un player');
});

const BUSCAR = `
<a href="https://cinehax.com/pelicula/496243-parasitos/">
  <img src="https://image.tmdb.org/t/p/w342/a.jpg" alt="Parásitos">
  <h3>Parásitos</h3><span>2019</span>
</a>
<a href="/serie/117376-vincenzo/">
  <img src="https://image.tmdb.org/t/p/w342/b.jpg" alt="Vincenzo">
  <span>2021</span>
</a>
<a href="https://cinehax.com/pelicula/1207413-parasito-oscuro/"><img alt="Parásito oscuro"><span>2023</span></a>`;

test('cinehax: el buscador devuelve el ID de TMDB y el tipo', () => {
  const hits = chx.parseSearch(BUSCAR, 'https://cinehax.com/buscar/?q=parasite');
  assert.equal(hits.length, 3);
  assert.equal(hits[0].tmdbId, '496243');
  assert.equal(hits[0].kind, 'movie');
  assert.equal(hits[0].year, 2019);
  assert.equal(hits[1].tmdbId, '117376');
  assert.equal(hits[1].kind, 'series');
  assert.ok(hits[1].ref.startsWith('serie:'));
});

test('cinehax: pickByTitle prefiere la coincidencia exacta', () => {
  const hits = chx.parseSearch(BUSCAR);
  assert.equal(chx.pickByTitle(hits, 'Parásitos', true).tmdbId, '496243');
  assert.equal(chx.pickByTitle(hits, 'Vincenzo', false).kind, 'series');
  assert.equal(chx.pickByTitle([], 'Nada', true), null);
});

// ---------------------------------------------------------------------------
// Resolución a HLS
// ---------------------------------------------------------------------------

test('cinehax: getStreams etiqueta los HLS como CineHax', async () => {
  chx.streamCache.clear();
  const page = `<html><body><button data-url="${HLS}"><span>VIDEOAPI</span></button>${'<p>x</p>'.repeat(40)}</body></html>`;
  const calls = [];
  const restore = stubFetch(async (url) => {
    calls.push(String(url));
    if (String(url).includes('.m3u8')) {
      return fakeRes({ body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\n720.m3u8\n' });
    }
    return fakeRes({ body: page });
  });
  try {
    const out = await chx.getStreams({ tmdbId: '496243', movie: true });
    assert.equal(out.length, 1);
    assert.equal(out[0].url, HLS);
    assert.equal(out[0].source, 'CineHax');
    assert.equal(out[0].audio, 'Latino');
    assert.ok(calls.some((u) => u.includes('/watch/?type=movie&id=496243')));
    assert.ok(out.diag.servers >= 4, 'suma los players de respaldo');
  } finally {
    restore();
    chx.streamCache.clear();
  }
});

test('cinehax: sin ID de TMDB ni título devuelve [] con diagnóstico', async () => {
  const out = await chx.getStreams({ movie: true });
  assert.equal(out.length, 0);
  assert.match(out.diag.reason, /sin ID de TMDB/);
});

// ---------------------------------------------------------------------------
// Integración con el pipeline
// ---------------------------------------------------------------------------

const INFO = {
  imdbId: 'tt6751668', name: 'Parasite', names: ['Parasite'], aliases: [],
  year: 2019, tmdbId: '496243', type: 'movie', videos: [], source: 'cinemeta',
};

test('pipeline: CineHax está registrada con el atajo por TMDB también en películas', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'chx');
  assert.ok(src, 'falta la fuente chx');
  assert.equal(src.label, 'CineHax');
  assert.equal(src.supportsMovies, true);
  assert.equal(src.skipSearch, true);
  assert.equal(src.directMovies, true);
  assert.equal(src.directAlways, true);
  assert.equal(typeof src.resolveByTmdbId, 'function');
});

test('pipeline: resolveByTmdbId corre en películas sin pasar por el buscador', async () => {
  pipeline.resultCache.clear();
  const original = chx.getStreams;
  const seen = [];
  chx.getStreams = async (opts) => {
    seen.push(opts);
    return [{ url: HLS, quality: '720p', server: 'VideoAPI', audio: 'Latino' }];
  };
  try {
    const out = await pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO, sources: [pipeline.CINEHAX],
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams[0].source, 'CineHax');
    assert.equal(out.streams[0].matchedEpisode, null);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].tmdbId, '496243');
    assert.equal(seen[0].movie, true);
    assert.equal(out.search.length, 0);
    assert.ok(out.sources.some((s) => s.direct && s.query === 'tmdb:496243'));
  } finally {
    chx.getStreams = original;
    pipeline.resultCache.clear();
  }
});

test('pipeline: CineHax suma streams aunque otra web ya encontró HLS', async () => {
  pipeline.resultCache.clear();
  const original = chx.getStreams;
  chx.getStreams = async () => [{ url: HLS, quality: '720p', server: 'VideoAPI' }];
  const other = {
    key: 'fake', label: 'Fake', supportsMovies: true,
    search: async () => [{ title: 'Parasite', year: 2019, ref: 'p' }],
    resolve: async () => [{ url: 'https://cdn.example.com/otro/master.m3u8', quality: '1080p' }],
  };
  try {
    const out = await pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO, sources: [other, pipeline.CINEHAX],
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams.length, 2);
    assert.ok(out.streams.some((s) => s.source === 'CineHax'));
  } finally {
    chx.getStreams = original;
    pipeline.resultCache.clear();
  }
});
