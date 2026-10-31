'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const dtp = require('../lib/detodopeliculas');

// ---------------------------------------------------------------------------
// Fixtures (markup reducido del tema Dooplay tal y como lo sirve el sitio)
// ---------------------------------------------------------------------------

const SEARCH_HTML = `
<div class="search-page">
  <article class="item">
    <div class="result-item">
      <a href="https://detodopeliculas.nu/serie/breaking-bad/" title="Breaking Bad">
        <img src="https://image.tmdb.org/t/p/w500/anFx9aTOOYqgS3v7x3R84Kz67ly.jpg" alt="Breaking Bad">
        <h2>Breaking Bad</h2>
        <span class="year">2008</span><span class="type">Serie</span>
      </a>
    </div>
  </article>
  <article class="item">
    <div class="result-item">
      <a href="https://detodopeliculas.nu/pelicula/escalera-al-infierno/">
        <img data-src="https://detodopeliculas.nu/wp-content/uploads/2022/12/escalera-200x300.jpg">
        <h3>Escalera al infierno</h3> <span class="year">2022</span> <span>Película</span>
      </a>
    </div>
  </article>
  <article class="item">
    <a href="https://detodopeliculas.nu/serie/breaking-bad/">Breaking Bad</a>
  </article>
  <a href="https://detodopeliculas.nu/genero/drama/">Drama</a>
</div>`;

const SERIES_HTML = `
<html><head>
  <meta property="og:title" content="Ver Tierra de Mafia (2025) Online Gratis en Español Latino HD">
  <meta property="og:description" content="Dos clanes del hampa se enfrentan.">
  <meta property="og:image" content="https://image.tmdb.org/t/p/original/tierra.jpg">
</head><body>
  <h1><img src="https://image.tmdb.org/t/p/w500/tierra.png" alt="">Tierra de Mafia</h1>
  <p><a href="https://detodopeliculas.nu/genero/crimen/">Crimen</a>
     <a href="https://detodopeliculas.nu/genero/drama/">Drama</a></p>
  <div class="seasons">
    <a href="https://detodopeliculas.nu/serie/tierra-de-mafiosos/?ep_season=2">Temporada 2</a>
    <a href="https://detodopeliculas.nu/serie/tierra-de-mafiosos/?ep_season=1">Temporada 1</a>
  </div>
  <div class="episodios">
    <article class="item se episodes" id="ep-1">
      <div class="episodiotitle">
        <a href="https://detodopeliculas.nu/episodio/pegar-o-torcer/">Pegar o torcer</a>
        <span class="numerando">1×1</span>
      </div>
    </article>
    <article class="item se episodes" id="ep-2">
      <div class="episodiotitle">
        <a href="https://detodopeliculas.nu/episodio/rompecabezas/">Rompecabezas</a>
        <span class="numerando">1×2</span>
      </div>
    </article>
    <article class="item se episodes" id="ep-3">
      <div class="episodiotitle">
        <a href="https://detodopeliculas.nu/episodio/plan-b/">Plan B</a>
        <span class="numerando">1×3</span>
      </div>
    </article>
    <article class="item se episodes" id="ep-4">
      <div class="episodiotitle">
        <a href="https://detodopeliculas.nu/episodio/territorio-de-pajaros/">Territorio de pájaros</a>
        <span class="numerando">2×5</span>
      </div>
    </article>
  </div>
</body></html>`;

const PLAYER_HTML = `
<div id="player" class="play-box">
  <div class="play-box-iframe" data-id="596"></div>
  <ul class="options">
    <li id="player-option-1" class="dooplay_player_option" data-type="movie" data-post="596" data-nume="1">
      <span class="title">Opción 1</span>
      <span class="server">Filemoon</span>
      <img src="https://detodopeliculas.nu/wp-content/themes/dooplay/assets/img/flags/lat.png">
    </li>
    <li id="player-option-2" class="dooplay_player_option" data-type="movie" data-post="596" data-nume="2">
      <span class="title">Opción 2</span>
      <span class="server">StreamWish</span>
      <img src="https://detodopeliculas.nu/wp-content/themes/dooplay/assets/img/flags/es.png">
    </li>
    <li id="player-option-3" class="dooplay_player_option" data-type="movie" data-post="596" data-nume="3">
      <span class="title">Opción 3</span>
      <img src="https://detodopeliculas.nu/wp-content/themes/dooplay/assets/img/flags/sub.png">
    </li>
    <li id="player-option-trailer" class="dooplay_player_option" data-type="movie" data-post="596" data-nume="trailer">
      <span class="title">Trailer</span>
    </li>
  </ul>
</div>`;

// ---------------------------------------------------------------------------
// Búsqueda
// ---------------------------------------------------------------------------

test('parseSearchResults: tipo, slug, año, póster y sin duplicados', () => {
  const hits = dtp.parseSearchResults(SEARCH_HTML, 'https://detodopeliculas.nu');
  assert.equal(hits.length, 2);
  assert.deepEqual(
    hits.map((h) => `${h.kind}:${h.slug}`).sort(),
    ['movie:escalera-al-infierno', 'series:breaking-bad']
  );
  const bb = hits.find((h) => h.slug === 'breaking-bad');
  assert.equal(bb.title, 'Breaking Bad');
  assert.equal(bb.year, 2008);
  assert.equal(bb.ref, 'serie/breaking-bad');
  assert.match(bb.poster, /image\.tmdb\.org/);

  const movie = hits.find((h) => h.slug === 'escalera-al-infierno');
  assert.equal(movie.title, 'Escalera al infierno');
  assert.equal(movie.year, 2022);
  assert.match(movie.poster, /escalera-200x300/);
});

test('parseSearchResults: no inventa resultados con enlaces que no son fichas', () => {
  const hits = dtp.parseSearchResults('<a href="https://detodopeliculas.nu/genero/terror/">Terror</a>');
  assert.equal(hits.length, 0);
});

// ---------------------------------------------------------------------------
// Ficha y episodios
// ---------------------------------------------------------------------------

test('parseEpisodes: saca slug + SxE de cada tarjeta', () => {
  const eps = dtp.cleanEpisodes(dtp.parseEpisodes(SERIES_HTML, 'https://detodopeliculas.nu'));
  assert.equal(eps.length, 4);
  assert.deepEqual(
    eps.map((e) => `${e.season}x${e.episode}:${e.slug}`),
    [
      '1x1:pegar-o-torcer',
      '1x2:rompecabezas',
      '1x3:plan-b',
      '2x5:territorio-de-pajaros',
    ]
  );
  assert.equal(eps[2].title, 'Plan B');
});

test('parseSeasons: temporadas enlazadas, ordenadas', () => {
  assert.deepEqual(dtp.parseSeasons(SERIES_HTML), [1, 2]);
});

test('parseFacts: título, año, póster y géneros', () => {
  const facts = dtp.parseFacts(SERIES_HTML);
  assert.equal(facts.title, 'Tierra de Mafia');
  assert.equal(facts.year, 2025);
  assert.match(facts.poster, /tierra/);
  assert.deepEqual(facts.genres, ['Crimen', 'Drama']);
});

test('cleanEpisodes: deduplica el mismo numerando', () => {
  const eps = dtp.cleanEpisodes([
    { slug: 'a', season: 1, episode: 2, distance: 2 },
    { slug: 'b', season: 1, episode: 2, distance: 0 },
    { slug: 'c', season: null, episode: null },
  ]);
  assert.equal(eps.length, 1);
  assert.equal(eps[0].slug, 'b');
});

// ---------------------------------------------------------------------------
// Reproductores
// ---------------------------------------------------------------------------

test('parsePlayerOptions: data-*, servidor, idioma y descarta el trailer', () => {
  const opts = dtp.parsePlayerOptions(PLAYER_HTML);
  assert.equal(opts.length, 3);
  assert.deepEqual(opts.map((o) => o.nume), ['1', '2', '3']);
  assert.equal(opts[0].post, '596');
  assert.equal(opts[0].type, 'movie');
  assert.equal(opts[0].server, 'Filemoon');
  assert.equal(opts[0].lang, 'Latino');
  assert.equal(opts[1].lang, 'Castellano');
  assert.equal(opts[2].lang, 'Subtitulado');
});

test('parsePlayerOptions: soporta variantes sin <li class="dooplay_player_option">', () => {
  const html = '<div class="servers"><button data-post="42" data-nume="7" data-type="tv">Servidor</button></div>';
  const opts = dtp.parsePlayerOptions(html);
  assert.equal(opts.length, 1);
  assert.deepEqual(
    { post: opts[0].post, nume: opts[0].nume, type: opts[0].type },
    { post: '42', nume: '7', type: 'tv' }
  );
});

test('parsePlayerOptions: sin data-post válido no devuelve nada', () => {
  assert.equal(dtp.parsePlayerOptions('<li class="dooplay_player_option" data-nume="1"></li>').length, 0);
  assert.equal(dtp.parsePlayerOptions('<li class="dooplay_player_option" data-post="x" data-nume="1" data-type="movie"></li>').length, 0);
});

test('embedUrlFrom: URL, iframe, //host y filtros de basura', () => {
  assert.equal(dtp.embedUrlFrom('https://filemoon.sx/e/abc'), 'https://filemoon.sx/e/abc');
  assert.equal(
    dtp.embedUrlFrom('<iframe src="https://streamwish.to/e/xyz" width="640"></iframe>'),
    'https://streamwish.to/e/xyz'
  );
  assert.equal(dtp.embedUrlFrom('//voe.sx/e/abc'), 'https://voe.sx/e/abc');
  assert.equal(dtp.embedUrlFrom('https:\\/\\/vidhide.com\\/e\\/abc'), 'https://vidhide.com/e/abc');
  assert.equal(dtp.embedUrlFrom('https://www.youtube.com/embed/abc'), '');
  assert.equal(dtp.embedUrlFrom(''), '');
});

test('embedFromJson: embed_url, html y respuestas anidadas', () => {
  assert.equal(dtp.embedFromJson({ embed_url: 'https://a.example/e/1' }), 'https://a.example/e/1');
  assert.equal(dtp.embedFromJson({ html: '<iframe src="https://b.example/e/2"></iframe>' }), 'https://b.example/e/2');
  assert.equal(dtp.embedFromJson({ data: { embed_url: 'https://c.example/e/3' } }), 'https://c.example/e/3');
  assert.equal(dtp.embedFromJson({ embed_url: null, type: false }), '');
  assert.equal(dtp.embedFromJson(null), '');
});

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

test('numerandoOf: formatos habituales', () => {
  assert.deepEqual(dtp.numerandoOf('1×3'), { season: 1, episode: 3 });
  assert.deepEqual(dtp.numerandoOf('Temporada 2 Episodio 05x12'), { season: 5, episode: 12 });
  assert.deepEqual(dtp.numerandoOf('2x05'), { season: 2, episode: 5 });
  assert.equal(dtp.numerandoOf('Temporada 1'), null);
  assert.equal(dtp.numerandoOf(''), null);
});

test('parseContentHref y refs: pelicula/serie con o sin host', () => {
  assert.deepEqual(
    dtp.parseContentHref('https://detodopeliculas.nu/serie/breaking-bad/', 'https://detodopeliculas.nu'),
    { kind: 'series', slug: 'breaking-bad' }
  );
  assert.deepEqual(
    dtp.parseContentHref('/pelicula/escalera-al-infierno/?x=1', 'https://detodopeliculas.nu'),
    { kind: 'movie', slug: 'escalera-al-infierno' }
  );
  assert.equal(dtp.parseContentHref('/genero/drama/', 'https://detodopeliculas.nu'), null);
  assert.equal(dtp.makeRef('movie', 'Escalera'), 'pelicula/escalera');
  assert.deepEqual(dtp.normalizeRef('serie/breaking-bad'), { kind: 'series', slug: 'breaking-bad' });
  assert.deepEqual(dtp.normalizeRef('pelicula/x'), { kind: 'movie', slug: 'x' });
  assert.deepEqual(dtp.normalizeRef('breaking-bad'), { kind: 'series', slug: 'breaking-bad' });
});

test('langOfLabel: idiomas de las opciones', () => {
  assert.equal(dtp.langOfLabel('Opción 1 Latino lat.png'), 'Latino');
  assert.equal(dtp.langOfLabel('Castellano'), 'Castellano');
  assert.equal(dtp.langOfLabel('Subtitulado'), 'Subtitulado');
  assert.equal(dtp.langOfLabel('Opción 4'), '');
});

test('detectPlayerMode: distingue Dooplay clásico, player JS y desconocido', () => {
  assert.equal(dtp.detectPlayerMode(PLAYER_HTML), 'dooplay');
  assert.equal(
    dtp.detectPlayerMode('<div class="player"><p>Cargando vídeo…</p><span>Servidor 1</span></div>'),
    'js'
  );
  assert.equal(dtp.detectPlayerMode('<div id="player"></div>'), 'unknown');
  assert.equal(
    dtp.detectPlayerMode('<div id="player"><iframe src="https://filemoon.sx/e/x"></iframe></div>'),
    'dooplay'
  );
});

test('streamsFromPage: una redirección a otra temporada no devuelve streams', async () => {
  const page = {
    url: 'https://detodopeliculas.nu/serie/tierra-de-mafiosos/?ep_season=1',
    body: SERIES_HTML,
    status: 200,
  };
  const out = await dtp.streamsFromPage(page, {
    slug: 'tierra-de-mafiosos',
    episodeSlug: 'territorio-de-pajaros',
    season: 2,
    episode: 5,
    movie: false,
    requestedUrl: 'https://detodopeliculas.nu/episodio/territorio-de-pajaros/',
  });
  assert.equal(out.length, 0);
  assert.match(out.diag.reason, /temporada 1/);
  assert.match(out.diag.redirectedFrom, /\/episodio\/territorio-de-pajaros\//);
});

test('challengeReason: explica el bloqueo de Cloudflare', () => {
  const e = new Error('HTTP 403 en https://detodopeliculas.nu/serie/x/');
  e.status = 403;
  assert.equal(dtp.isChallengeError(e), true);
  assert.match(dtp.challengeReason(e), /Cloudflare/);
  assert.equal(dtp.isChallengeError(new Error('HTTP 404')), false);
});
