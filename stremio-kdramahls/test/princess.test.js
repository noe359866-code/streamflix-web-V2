'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const princess = require('../lib/princess');
const pipeline = require('../lib/pipeline');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SEARCH = `
<div class="row">
  <div class="col-6 col-md-4">
    <a href="https://www.doramasprincess.com/serie/the-double-582" class="item">
      <div class="item-picture"><img data-src="https://www.doramasprincess.com/public/upload/cover/the-double.webp" alt="The Double"></div>
      <h2 class="item-title">The Double</h2>
    </a>
  </div>
  <div class="col-6 col-md-4">
    <a href="https://www.doramasprincess.com/serie/the-double-game-1889" class="item">
      <div class="item-picture"><img data-src="https://www.doramasprincess.com/public/upload/cover/the-double-game.webp" alt="The Double Game"></div>
    </a>
  </div>
  <div class="col-6 col-md-4">
    <a href="https://www.doramasprincess.com/serie/the-best-thing-1080" class="item">
      <img src="https://www.doramasprincess.com/public/upload/cover/best.webp" alt="The Best Thing">
    </a>
  </div>
</div>`;

const FICHA = `
<html><head>
  <meta property="og:title" content="Ver The Double sub español gratis online">
  <meta property="og:image" content="https://www.doramasprincess.com/public/upload/cover/the-double.webp">
</head><body>
  <h1 class="aniyt-watch-post-title">The Double</h1>
  <div class="season-list">
    <a href="https://www.doramasprincess.com/serie/the-double-582-1-season-1-episode">Capitulo 1</a>
    <a href="https://www.doramasprincess.com/serie/the-double-582-2-season-1-episode">Capitulo 2</a>
    <a href="https://www.doramasprincess.com/serie/the-double-582-1-season-2-episode">Capitulo 1 · T2</a>
  </div>
</body></html>`;

const EPISODIO = `
<div class="nav-player-select dropdown">
  <a class="dropdown-toggle btn-service selected" href="#" data-embed="26773" role="button" id="videoSource">
    Reproductores: <span>Voe.sx</span> ↓ Mas Opciones</a>
  <div class="dropdown-menu">
    <button type="button" class="btn-service dropdown-source selected" data-embed="26773"><span class="name">Voe.sx</span> <span class="language">Sub español</span></button>
    <button type="button" class="btn-service dropdown-source" data-embed="26774"><span class="name">Personalizado</span> <span class="language">Sub español</span></button>
    <button type="button" class="btn-service dropdown-source" data-embed="26780"><span class="name">Filemoon</span> <span class="language">Latino</span></button>
  </div>
</div>`;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('princess: el buscador devuelve las fichas /serie/<slug>-<id>', () => {
  const hits = princess.parseSearch(SEARCH);
  assert.equal(hits.length, 3);
  assert.equal(hits[0].title, 'The Double');
  assert.equal(hits[0].ref, '/serie/the-double-582');
  assert.equal(hits[0].kind, 'series');
  assert.equal(hits[0].poster, 'https://www.doramasprincess.com/public/upload/cover/the-double.webp');
  assert.equal(hits[1].title, 'The Double Game');
});

test('princess: la ficha mapea temporada y episodio desde la URL', () => {
  const meta = princess.parseMeta(FICHA, '/serie/the-double-582');
  assert.equal(meta.title, 'The Double', 'quita el "Ver … sub español" del og:title');
  assert.equal(meta.episodes.length, 3);
  assert.deepEqual(
    meta.episodes.map((e) => `${e.season}x${e.episode}`),
    ['1x1', '1x2', '2x1'],
  );
});

test('princess: los reproductores salen de data-embed con su nombre e idioma', () => {
  const servers = princess.parseServers(EPISODIO);
  // El <a> del dropdown no es un botón con data-embed: solo cuentan los <button>.
  assert.equal(servers.length, 3);
  assert.deepEqual(servers.map((s) => s.id), ['26773', '26774', '26780']);
  assert.equal(servers[0].server, 'Voe.sx');
  assert.equal(servers[0].lang, 'Sub español');
  assert.equal(servers[2].server, 'Filemoon');
  assert.equal(servers[2].lang, 'Latino');
});

test('princess: la URL del episodio sigue el patrón del sitio', () => {
  const ref = '/serie/the-double-582';
  assert.equal(
    `${princess.base()}${ref}-1-season-1-episode`,
    'https://www.doramasprincess.com/serie/the-double-582-1-season-1-episode',
  );
});

test('princess: registrada como fuente de series (no de películas)', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'dr-prs');
  assert.ok(src, 'dr-prs registrada');
  assert.equal(src.supportsMovies, false);
  assert.equal(src.experimental, false);
  assert.ok(!pipeline.DEFAULT_SOURCES.some((s) => s.key === 'dr-prs'), 'retirada por selección del usuario');
});
