'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const lat = require('../lib/doramaslat');
const dtp = require('../lib/detodopeliculas');
const pipeline = require('../lib/pipeline');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SEARCH = `
<div class="result-item">
  <article>
    <div class="image"><a href="https://doramaslat.com/tvshows/goblin-el-solitario-ser-inmortal-doramas-latino/"><img src="https://doramaslat.com/wp-content/uploads/2023/04/goblin.webp" alt="Goblin: El solitario ser inmortal – Doramas Latino"></a></div>
    <div class="details"><h2><a href="https://doramaslat.com/tvshows/goblin-el-solitario-ser-inmortal-doramas-latino/">Goblin: El solitario ser inmortal – Doramas Latino</a></h2></div>
  </article>
</div>
<div class="result-item">
  <article>
    <div class="image"><a href="https://doramaslat.com/movies/mision-secreta-pelicula-en-espanol-latino/"><img src="https://doramaslat.com/wp-content/uploads/2023/05/secreta.webp" alt="Misión secreta – Pelicula en español latino"></a></div>
  </article>
</div>`;

const FICHA = `
<html><head>
  <meta property="og:title" content="Goblin: El solitario ser inmortal &#8211; Doramas Latino &#8211; DORAMAS LATINO">
  <meta property="og:image" content="https://doramaslat.com/wp-content/uploads/2023/04/goblin.webp">
</head><body>
  <h1>Goblin: El solitario ser inmortal</h1>
  <div id="episodes">
    <a href='https://doramaslat.com/episodes/goblin-el-solitario-ser-inmortal-1x1/'>1x1</a>
    <a href='https://doramaslat.com/episodes/goblin-el-solitario-ser-inmortal-1x2/'>1x2</a>
    <a href='https://doramaslat.com/episodes/goblin-el-solitario-ser-inmortal-2x1/'>2x1</a>
  </div>
</body></html>`;

const EPISODIO = `
<div class="player">
  <ul class="options">
    <li id='player-option-1' class='dooplay_player_option' data-type='tv' data-post='19477' data-nume='1'><span class="title">Opción 1</span><span class="server">OK.ru</span></li>
    <li id='player-option-2' class='dooplay_player_option' data-type='tv' data-post='19477' data-nume='streamaly'><span class="title">Opción 2</span><span class="server">Streamaly</span></li>
  </ul>
</div>`;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('doramaslat: el buscador distingue series y películas', () => {
  const hits = lat.parseSearch(SEARCH);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Goblin: El solitario ser inmortal');
  assert.equal(hits[0].kind, 'series');
  assert.equal(hits[0].ref, 'series:goblin-el-solitario-ser-inmortal-doramas-latino');
  assert.equal(hits[1].kind, 'movie');
  assert.equal(hits[1].title, 'Misión secreta', 'quita la coletilla del sitio');
  assert.equal(hits[1].ref, 'movie:mision-secreta-pelicula-en-espanol-latino');
});

test('doramaslat: la ficha lista los episodios con su URL', () => {
  const meta = lat.parseMeta(FICHA, 'series:goblin-el-solitario-ser-inmortal-doramas-latino');
  assert.equal(meta.title, 'Goblin: El solitario ser inmortal');
  assert.deepEqual(meta.episodes.map((e) => `${e.season}x${e.episode}`), ['1x1', '1x2', '2x1']);
  assert.equal(
    meta.episodes[0].url,
    'https://doramaslat.com/episodes/goblin-el-solitario-ser-inmortal-1x1/',
  );
});

test('doramaslat: refs y URLs de ficha', () => {
  assert.deepEqual(lat.parseRef('movie:animales'), { kind: 'movie', slug: 'animales' });
  assert.deepEqual(lat.parseRef('series:goblin'), { kind: 'series', slug: 'goblin' });
  assert.equal(lat.pageUrlFor({ kind: 'movie', slug: 'animales' }), 'https://doramaslat.com/movies/animales/');
  assert.equal(lat.pageUrlFor({ kind: 'series', slug: 'goblin' }), 'https://doramaslat.com/tvshows/goblin/');
  assert.equal(lat.makeRef('series', '/goblin/'), 'series:goblin');
});

test('doramaslat: usa el parser de opciones de Dooplay', () => {
  const opts = dtp.parsePlayerOptions(EPISODIO);
  assert.equal(opts.length, 2);
  assert.deepEqual(opts.map((o) => o.nume), ['1', 'streamaly']);
  assert.equal(opts[0].post, '19477');
  assert.equal(opts[0].type, 'tv');
  assert.ok(/ok/i.test(opts[0].server), 'el nombre del servidor se conserva');
});

test('doramaslat: registrada como fuente de películas y series', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'dr-lat');
  assert.ok(src, 'dr-lat registrada');
  assert.equal(src.supportsMovies, true);
  assert.ok(!pipeline.DEFAULT_SOURCES.some((s) => s.key === 'dr-lat'), 'retirada por selección del usuario');
});
