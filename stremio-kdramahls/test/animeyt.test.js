'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const animeyt = require('../lib/animeyt');
const pipeline = require('../lib/pipeline');

// ---------------------------------------------------------------------------
// Fixtures (tal y como los sirve el sitio / el lector público)
// ---------------------------------------------------------------------------

// El lector envuelve el JSON de la API en un <pre>.
const SEARCH = `<html><head><meta name="color-scheme" content="light dark"></head><body><pre style="word-wrap: break-word; white-space: pre-wrap;">{"query":"one piece","results":[{"id":107894,"title":"One Piece: Arco de Elbaph","title_english":"","type":"TV","status":"Hiatus","season":"Otoño 1999","rating":9.2,"url":"https://animeyt.cc/tv/one-piece-arco-de-elbaph/","image":"https://animeyt.cc/wp-content/uploads/2026/07/elbaph.webp"},{"id":107900,"title":"One Piece Film: Red","title_english":"","type":"Película","status":"Finalizado","season":"Verano 2022","rating":8.1,"url":"https://animeyt.cc/pelicula/one-piece-film-red/","image":"https://animeyt.cc/wp-content/uploads/2022/08/red.webp"}]}</pre></body></html>`;

const FICHA = `
<html><head>
  <meta property="og:image" content="https://animeyt.cc/wp-content/uploads/2026/07/elbaph.webp" />
  <title>One Piece: Arco de Elbaph - AnimeYT</title>
</head><body>
  <article data-post-id="107894" data-anime-id="107894">
    <h1 class="aniyt-watch-post-title">One Piece: Arco de Elbaph</h1>
    <section class="abismo-episode-browser" data-anime-id="107894" data-endpoint="https://animeyt.cc/wp-json/aniyt/v1/anime-episode-browser">
      <header><h2>Episodios</h2><p>22 publicados</p></header>
      <a class="aniyt-button" href="https://animeyt.cc/107474/anime/one-piece-capitulo-1159/">Ver desde el primer episodio disponible</a>
      <div class="abismo-episode-card" data-episode-id="116278">
        <a href="https://animeyt.cc/107474/anime/one-piece-capitulo-1159/">One Piece Capitulo 1159</a>
      </div>
      <div class="abismo-episode-card" data-episode-id="115731">
        <a href="https://animeyt.cc/107475/anime/one-piece-capitulo-1158/">One Piece Capitulo 1158</a>
      </div>
    </section>
  </article>
</body></html>`;

const OPTIONS = `<html lang="es"><head><title>Reproducir</title></head><body>
<div class="azaku-player-container"><button id="azakuPlayButton">Play</button></div>
<script>
const azakuEncodedURL = "aHR0cHM6Ly9teXRzdW1pLmNvbS9tdWx0aXBsYXllci9jb250ZW5lZG9yLnBocD9pZD13bllPRVlzbDNB";
const playBtn = document.getElementById('azakuPlayButton');
</script>
</body></html>`;

const CONTAINER = `<html lang="es"><head><title>One Piece ep. 1159 — Mytsumi</title></head><body>
<script>
const videoTabs = [{"id":52057,"container_id":"wnYOEYsl3A","tab_name":"Moon","url":"https:\\/\\/bysesukior.com\\/e\\/r99ga75t06w1\\/op-1158-720p-v1","status":"active","is_mp4":false},{"id":52060,"container_id":"wnYOEYsl3A","tab_name":"OK","url":"https:\\/\\/ok.ru\\/videoembed\\/14130522688172","status":"active","is_mp4":false},{"id":52061,"container_id":"wnYOEYsl3A","tab_name":"Epsilon","url":"https:\\/\\/ytplay.rpmvid.com\\/#eaxxiz","status":"active","is_mp4":false}];
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('animeyt: la búsqueda sale del JSON envuelto por el lector', () => {
  const hits = animeyt.parseSearch(SEARCH);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'One Piece: Arco de Elbaph');
  assert.equal(hits[0].ref, '/tv/one-piece-arco-de-elbaph/');
  assert.equal(hits[0].kind, 'series');
  assert.equal(hits[0].poster, 'https://animeyt.cc/wp-content/uploads/2026/07/elbaph.webp');
  assert.equal(hits[1].kind, 'movie', 'las películas se marcan como movie');
});

test('animeyt: la ficha lista episodios con su URL real', () => {
  const meta = animeyt.parseMeta(FICHA, '/tv/one-piece-arco-de-elbaph/');
  assert.equal(meta.title, 'One Piece: Arco de Elbaph');
  assert.equal(meta.animeId, '107894');
  assert.equal(meta.declaredTotal, 22);
  assert.equal(meta.episodes.length, 2);
  // Orden ascendente por episodio.
  assert.deepEqual(meta.episodes.map((e) => e.episode), [1158, 1159]);
  const last = meta.episodes.find((e) => e.episode === 1159);
  assert.equal(last.season, 1);
  assert.equal(last.url, 'https://animeyt.cc/107474/anime/one-piece-capitulo-1159/');
});

test('animeyt: el reproductor viene en Base64 dentro del JS', () => {
  assert.equal(
    animeyt.decodedPlayerUrl(OPTIONS),
    'https://mytsumi.com/multiplayer/contenedor.php?id=wnYOEYsl3A',
  );
  assert.equal(animeyt.decodedPlayerUrl('<p>nada</p>'), '');
});

test('animeyt: el contenedor publica los tabs reales', () => {
  const tabs = animeyt.tabsFrom(CONTAINER);
  assert.equal(tabs.length, 3);
  assert.equal(tabs[1].server, 'OK');
  assert.equal(tabs[1].url, 'https://ok.ru/videoembed/14130522688172');
  assert.equal(tabs[0].url, 'https://bysesukior.com/e/r99ga75t06w1/op-1158-720p-v1');
  assert.equal(tabs[2].url, 'https://ytplay.rpmvid.com/#eaxxiz');
});

test('animeyt: figura como experimental y no entra por defecto', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'an-yt');
  assert.ok(src, 'an-yt registrada');
  assert.equal(src.supportsMovies, true);
  assert.equal(src.experimental, true);
  const byDefault = pipeline.DEFAULT_SOURCES.map((s) => s.key);
  assert.ok(!byDefault.includes('an-yt'), 'apagada salvo ADDON_EXPERIMENTAL=1');
});
