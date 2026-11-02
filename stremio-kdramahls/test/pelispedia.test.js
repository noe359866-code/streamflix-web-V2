'use strict';

/**
 * PelisPedia (pelispedia.is): buscador `/?s=`, fichas `/pelicula/` y `/serie/`,
 * episodios `/capitulo/<slug>-temporada-S-capitulo-E/` y pestañas
 * "OPCIÓN N -Latino/Castellano/VOSE" con iframes de `trembed`.
 * Tests con HTML inyectado, sin red.
 */

process.env.VERIFY_HLS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');

const ppd = require('../lib/pelispedia');
const pipeline = require('../lib/pipeline');

const BASE = 'https://pelispedia.is';

const SEARCH = `
<main class="site-main">
  <article class="post">
    <div class="post-thumbnail">
      <a class="lnk-blk" href="${BASE}/pelicula/matrix-reloaded/">
        <img src="https://image.tmdb.org/t/p/w500/ayZkaN2f3ASjWW8ooCfuJT3T8Va.jpg" alt="Matrix Reloaded">
      </a>
    </div>
    <h2 class="entry-title">Matrix Reloaded</h2>
    <span>HD 1080P 2003 Ver pelicula</span>
  </article>
  <article class="post">
    <a href="/serie/ben-10-supremacia-alienigena/" class="lnk-blk">
      <img data-src="https://image.tmdb.org/t/p/w500/4mk8iFUbTyUtjeYZDU5zgPm2o1s.jpg" alt="Ben 10: Supremacía Alienígena">
    </a>
    <h2 class="entry-title">Ben 10: Supremacía Alienígena</h2>
    <span>2010 Ver Serie</span>
  </article>
  <article class="post">
    <a class="lnk-blk" href="${BASE}/pelicula/matrix/">Matrix</a>
    <h2 class="entry-title">Matrix</h2>
    <span>1999 Ver pelicula</span>
  </article>
  <a href="${BASE}/cartelera-peliculas/">Cartelera</a>
  <a href="${BASE}/category/accion/">Acción</a>
  <a href="${BASE}/pelicula/matrix/">Duplicado</a>
</main>`;

const MOVIE = `
<html><head>
<meta property="og:title" content="Ver Matrix Completa en HD - PELISPEDIA">
<meta property="og:image" content="https://image.tmdb.org/t/p/w185/hq3jO2nuVBOYpqKUTRk3L64aius.jpg">
</head><body>
<h1>Matrix</h1>
<ul class="idTabs">
  <li><a href="#options-0">OPCIÓN 1 -Latino</a></li>
  <li><a href="#options-1">OPCIÓN 2 -Castellano</a></li>
  <li><a href="#options-2">OPCIÓN 3 -VOSE</a></li>
</ul>
<div id="options-0"><iframe loading="lazy" src="https://trembed.com.ve/embed/abc123" allowfullscreen></iframe></div>
<div id="options-1"><iframe loading="lazy" data-src="https://trembed2.test/embed/def456" allowfullscreen></iframe></div>
<div id="options-2"><iframe src="https://cdn.example.com/vose/master.m3u8"></iframe></div>
<a href="${BASE}/?trdownload=3&trid=7482">Descargar</a>
</body></html>`;

const SERIES = `
<html><head>
<meta property="og:title" content="Ver Ben 10: Supremacía Alienígena Temporadas Completas en HD - PELISPEDIA">
<meta property="og:image" content="https://image.tmdb.org/t/p/w185/4mk8iFUbTyUtjeYZDU5zgPm2o1s.jpg">
</head><body>
<h1>Ben 10: Supremacía Alienígena</h1>
<div class="episodes">
  <a href="${BASE}/capitulo/ben-10-supremacia-alienigena-temporada-1-capitulo-1/">1x1</a>
  <a href="${BASE}/capitulo/ben-10-supremacia-alienigena-temporada-1-capitulo-2/">1x2</a>
  <a href="${BASE}/capitulo/ben-10-supremacia-alienigena-temporada-2-capitulo-1/">2x1</a>
  <a href="${BASE}/serie/ben-10-supremacia-alienigena/temporada/3/capitulo/4/">3x4</a>
</div>
<div class="options" data-post="7482" data-season="1"></div>
</body></html>`;

const EPISODE = `
<html><head><title>Ben 10 T1 C1</title></head><body>
<ul class="idTabs">
  <li><a href="#options-0">OPCIÓN 1 -Latino</a></li>
</ul>
<div id="options-0"><iframe src="https://cdn.example.com/ben10/t1e1/master.m3u8"></iframe></div>
<p>Descargar enlaces</p>
<table><tr><td><a href="${BASE}/?trdownload=3&trid=7482">Descargar</a></td></tr></table>
</body></html>`;

test('pelispedia: parsea el buscador (película vs serie, carátula y año)', () => {
  const hits = ppd.parseSearch(SEARCH, `${BASE}/?s=matrix`);
  assert.equal(hits.length, 3, 'dedupe por URL y sin enlaces de navegación');
  const movie = hits.find((h) => h.slug === 'matrix-reloaded');
  assert.equal(movie.kind, 'movie');
  assert.equal(movie.title, 'Matrix Reloaded');
  assert.equal(movie.year, 2003);
  assert.equal(movie.ref, `${BASE}/pelicula/matrix-reloaded/`);
  assert.ok(movie.poster.includes('image.tmdb.org'));
  const series = hits.find((h) => h.slug === 'ben-10-supremacia-alienigena');
  assert.equal(series.kind, 'series');
  assert.ok(series.poster.includes('image.tmdb.org'), 'usa data-src');
  const rel = hits.find((h) => h.slug === 'matrix');
  assert.equal(rel.title, 'Matrix');
  assert.equal(rel.year, 1999);
});

test('pelispedia: searchShows pide /?s= y cachea', async () => {
  ppd.searchCache.clear();
  let calls = 0;
  const fetchPage = async (url) => {
    calls += 1;
    assert.match(url, /\?s=matrix/);
    return { body: SEARCH, url };
  };
  const hits = await ppd.searchShows('matrix', { fetchPage });
  assert.equal(hits.length, 3);
  assert.equal(calls, 1);
});

test('pelispedia: la ficha de serie lista episodios en los dos formatos de URL', () => {
  // El og:title del tema añade "Temporadas Completas en HD": se limpia.
  const meta = ppd.parseMeta(SERIES, `${BASE}/serie/ben-10-supremacia-alienigena/`);
  assert.equal(meta.kind, 'series');
  assert.equal(meta.title, 'Ben 10: Supremacía Alienígena');
  assert.deepEqual(
    meta.episodes.map((e) => `${e.season}x${e.episode}`),
    ['1x1', '1x2', '2x1', '3x4']
  );
  assert.deepEqual(meta.seasonPosts, [{ post: '7482', season: 1 }]);
});

test('pelispedia: las pestañas de opciones dan el idioma de cada iframe', () => {
  const parsed = ppd.parsePlayers(MOVIE, `${BASE}/pelicula/matrix/`);
  assert.equal(parsed.players.length, 3);
  const urls = parsed.players.map((p) => p.url);
  assert.ok(urls.includes('https://trembed.com.ve/embed/abc123'));
  assert.ok(urls.includes('https://trembed2.test/embed/def456'), 'acepta data-src');
  assert.equal(parsed.players[0].audio, 'Latino');
  assert.equal(parsed.players[1].audio, 'Castellano');
  assert.equal(parsed.players[2].audio, 'Sub Español');
  assert.deepEqual(parsed.options.map((o) => o.n), [1, 2, 3]);
});

test('pelispedia: resolveTargetUrl elige el episodio o compone la URL del tema', () => {
  const ref = `${BASE}/serie/ben-10-supremacia-alienigena/`;
  const meta = ppd.parseMeta(SERIES, ref);
  assert.equal(
    ppd.resolveTargetUrl(ref, meta, { season: 2, episode: 1 }),
    `${BASE}/capitulo/ben-10-supremacia-alienigena-temporada-2-capitulo-1/`
  );
  assert.equal(
    ppd.resolveTargetUrl(ref, meta, { season: 9, episode: 7 }),
    `${BASE}/capitulo/ben-10-supremacia-alienigena-temporada-9-capitulo-7/`
  );
  assert.equal(
    ppd.resolveTargetUrl(`${BASE}/pelicula/matrix/`, { episodes: [] }, { movie: true }),
    `${BASE}/pelicula/matrix/`
  );
});

test('pelispedia: getStreams resuelve el .m3u8 de la opción elegida', async () => {
  ppd.streamCache.clear();
  ppd.metaCache.clear();
  const seen = [];
  const fetchPage = async (url) => {
    seen.push(url);
    if (url.includes('/serie/')) return { body: SERIES, url };
    if (url.includes('/capitulo/')) return { body: EPISODE, url };
    return { body: '', url };
  };
  const list = await ppd.getStreams(
    `${BASE}/serie/ben-10-supremacia-alienigena/`,
    { season: 1, episode: 1 },
    { fetchPage }
  );
  assert.ok(seen.some((u) => u.includes('temporada-1-capitulo-1')), 'abre el capítulo pedido');
  assert.equal(list.length, 1);
  assert.equal(list[0].url, 'https://cdn.example.com/ben10/t1e1/master.m3u8');
  assert.equal(list[0].source, 'PelisPedia');
  assert.equal(list.diag.hls, 1);
  ppd.streamCache.clear();
});

test('pelispedia: getStreams entrega MP4 directos si la ficha los publica', async () => {
  ppd.streamCache.clear();
  const page = `<video controls><source src="https://cdn.example.com/matrix-1080.mp4" label="1080p"></video>`;
  const list = await ppd.getStreams(`${BASE}/pelicula/matrix/`, { movie: true }, {
    fetchPage: async (url) => ({ body: page, url }),
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'video');
  assert.equal(list[0].url, 'https://cdn.example.com/matrix-1080.mp4');
  ppd.streamCache.clear();
});

test('pelispedia: los enlaces de descarga (1fichier/pastea) no son reproductores', () => {
  const players = ppd.parsePlayers(MOVIE, `${BASE}/pelicula/matrix/`);
  const urls = players.players.map((p) => p.url);
  assert.equal(urls.some((u) => /pastea\.me|1fichier|uptobox/.test(u)), false);
  assert.deepEqual(ppd.parseDirectMedia(MOVIE, `${BASE}/pelicula/matrix/`), []);
});

test('pelispedia: registrada en el pipeline como fuente con películas', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'ppd');
  assert.ok(src, 'falta ppd en ALL_SOURCES');
  assert.equal(src.supportsMovies, true);
  assert.equal(src.label, 'PelisPedia');
  assert.ok(!pipeline.DEFAULT_SOURCES.includes(src));
});
