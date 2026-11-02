'use strict';

/**
 * AnimeD23: buscador `/?s=`, fichas `/anime/<slug>/`, capítulos
 * `/capitulo/<slug>-ep-<n>/` y contenedor del reproductor
 * (`animed23.online/container.php?id=D23-…`) con idioma SUB/LAT/CAST y un
 * servidor de vídeo por calidad (Byse) + enlaces de descarga.
 * Tests con HTML inyectado, sin red.
 */

process.env.VERIFY_HLS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');

const ad23 = require('../lib/animed23');
const pipeline = require('../lib/pipeline');

const BASE = 'https://animed23.com';
const PLAYER = 'https://animed23.online';

const SEARCH = `
<section class="d23-search-index">
  <article class="d23-card">
    <a href="${BASE}/anime/black-clover/" title="Black Clover">
      <img src="https://i0.wp.com/animed23.com/wp-content/uploads/2026/10/6942e8gf876g028f5fb.jpg?resize=260,369" alt="Black Clover">
      <span>TV · Finalizado · Lat/Sub</span>
    </a>
  </article>
  <article class="d23-card">
    <a href="https://animed23.com/anime/black-clover-temporada-2/">
      <img data-src="https://i0.wp.com/animed23.com/wp-content/uploads/2026/09/9BDfcMuoX2SRPYE3.webp" alt="Black Clover Temporada 2">
      <span>TV · En emisión</span>
    </a>
  </article>
  <a href="${BASE}/anime/black-clover/">Duplicado</a>
  <a href="${BASE}/anime/?status=&order=update">Catálogo</a>
  <a href="${BASE}/capitulo/black-clover-ep-1/">Capítulo</a>
</section>
<section class="d23-discovery">
  <h2>Quizás te interese</h2>
  <a href="${BASE}/anime/otro-anime-cualquiera/">Otro anime</a>
</section>`;

const ANIME = `
<html><head>
<meta property="og:title" content="Black Clover Sub Español Online - AnimeD23">
<meta property="og:image" content="https://i0.wp.com/animed23.com/wp-content/uploads/2026/10/6942e8gf876g028f5fb.jpg">
</head><body>
<h1>Black Clover</h1>
<div class="d23-episodes">
  <a href="${BASE}/capitulo/black-clover-ep-1/">EP 1</a>
  <a href="${BASE}/capitulo/black-clover-ep-2/">EP 2</a>
  <a href="${BASE}/capitulo/black-clover-ep-12/">EP 12</a>
  <a href="${BASE}/anime/otro/">Otra ficha</a>
</div>
</body></html>`;

const CHAPTER = `
<html><head><title>Black Clover ep. 12 Sub Español</title></head><body>
<h1>Black Clover ep. 12</h1>
<p>Black Clover · Episodio 12</p>
<a class="btn" href="${PLAYER}/container.php?id=D23-37A68F574C25&open=1" target="_blank">Abrir reproductor</a>
<a href="${BASE}/anime/black-clover/">Volver</a>
</body></html>`;

const CONTAINER_LANGS = `
<html><body>
<div class="lang">
  <a href="${PLAYER}/container.php?id=D23-37A68F574C25&open=1&lang=SUB">SUB Subtitulado</a>
  <a href="${PLAYER}/container.php?id=D23-37A68F574C25&open=1&lang=LAT">LAT Latino</a>
  <a href="${PLAYER}/container.php?id=D23-37A68F574C25&open=1&lang=CAST">CAST Castellano</a>
</div>
</body></html>`;

const CONTAINER_SERVERS = `
<html><body>
<div class="server-tab">Video | Byse</div>
<div class="qualities">
  <a href="https://cdn.example.com/black-clover/e12/720p/master.m3u8" title="Byse · 720p">
    <img src="${PLAYER}/uploads/servers/server_byse.jpg" alt="Byse">
  </a>
  <a href="https://cdn.example.com/black-clover/e12/1080p/master.m3u8" title="Byse · 1080p">
    <img src="${PLAYER}/uploads/servers/server_byse.jpg" alt="Byse">
  </a>
  <a href="https://mega.nz/file/QEYTECjI#wLwjv41" title="MEGA · 720p">MEGA</a>
  <a href="https://gofile.io/d/pmBiqW7j" title="Gofile · 720p">Gofile</a>
  <a href="https://www.fireload.com/1702d0b5ac51a30a/12.BC.720p.mp4" title="Fireload · 720p">Fireload</a>
  <a href="https://videos.example.com/black-clover-e12.mp4" title="Espejo · 720p">Espejo MP4</a>
</div>
</body></html>`;

test('animed23: parsea el buscador y corta las recomendaciones', () => {
  const hits = ad23.parseSearch(SEARCH, `${BASE}/?s=black+clover`);
  assert.equal(hits.length, 2, 'dedupe, sin catálogo/capítulos ni "Quizás te interese"');
  assert.equal(hits[0].title, 'Black Clover');
  assert.equal(hits[0].slug, 'black-clover');
  assert.equal(hits[0].ref, `${BASE}/anime/black-clover/`);
  assert.ok(hits[0].poster.includes('wp-content'));
  assert.equal(hits[1].title, 'Black Clover Temporada 2');
  assert.ok(hits[1].poster.includes('9BDfcMuoX2SRPYE3'), 'usa data-src');
});

test('animed23: searchShows pide /?s= y cachea', async () => {
  ad23.searchCache.clear();
  let calls = 0;
  const hits = await ad23.searchShows('black clover', {
    fetchPage: async (url) => {
      calls += 1;
      return { body: SEARCH, url };
    },
  });
  assert.equal(hits.length, 2);
  assert.equal(calls, 1);
});

test('animed23: la ficha lista los capítulos y su número', () => {
  const meta = ad23.parseMeta(ANIME, `${BASE}/anime/black-clover/`);
  assert.equal(meta.title, 'Black Clover');
  assert.deepEqual(meta.episodes.map((e) => e.episode), [1, 2, 12]);
  assert.equal(meta.episodes[2].url, `${BASE}/capitulo/black-clover-ep-12/`);
  assert.equal(ad23.episodeNumberFromUrl(`${BASE}/capitulo/x-1x5/`), 5);
  assert.equal(ad23.episodeNumberFromUrl(`${BASE}/capitulo/x-episodio-7/`), 7);
});

test('animed23: del capítulo sale el id del contenedor del reproductor', () => {
  assert.deepEqual(ad23.parseContainers(CHAPTER), ['D23-37A68F574C25']);
  assert.deepEqual(ad23.parseContainers('<a href="https:\\/\\/animed23.online\\/container.php?id=D23-F4916499AE1C&open=1">x</a>'),
    ['D23-F4916499AE1C']);
  assert.deepEqual(ad23.parseContainers('<p>sin reproductor</p>'), []);
});

test('animed23: el contenedor declara los idiomas disponibles', () => {
  assert.deepEqual(ad23.parseLangs(CONTAINER_LANGS, `${PLAYER}/container.php?id=D23-1&open=1`), ['SUB', 'LAT', 'CAST']);
  assert.deepEqual(ad23.parseLangs('<p>Cargando…</p>', `${PLAYER}/x`), []);
  assert.equal(ad23.audioForLang('SUB'), 'Sub Español');
  assert.equal(ad23.audioForLang('LAT'), 'Latino');
  assert.equal(ad23.audioForLang('CAST'), 'Castellano');
});

test('animed23: los servidores salen con calidad y sin las descargas', () => {
  const servers = ad23.parseServers(CONTAINER_SERVERS, `${PLAYER}/container.php?id=D23-1&open=1&lang=SUB`);
  const urls = servers.map((s) => s.url);
  assert.equal(urls.length, 3, 'dos .m3u8 + un MP4; MEGA/Gofile/Fireload fuera');
  assert.ok(urls.some((u) => u.endsWith('720p/master.m3u8')));
  assert.ok(urls.some((u) => u.endsWith('1080p/master.m3u8')));
  assert.equal(servers.find((s) => /1080p/.test(s.url)).quality, '1080p');
  assert.equal(servers.find((s) => /\.mp4$/.test(s.url)).direct, true);
  assert.equal(urls.some((u) => /mega\.nz|gofile\.io|fireload\.com/.test(u)), false);
});

test('animed23: getStreams recorre idiomas y devuelve los enlaces del capítulo', async () => {
  ad23.streamCache.clear();
  ad23.metaCache.clear();
  const asked = [];
  const fetchPage = async (url) => {
    asked.push(url);
    if (url.includes('/anime/')) return { body: ANIME, url };
    if (url.includes('/capitulo/')) return { body: CHAPTER, url };
    if (url.includes('lang=SUB')) return { body: CONTAINER_SERVERS, url };
    if (url.includes('lang=LAT')) return { body: CONTAINER_SERVERS.replace(/720p/g, '480p'), url };
    if (url.includes('lang=CAST')) return { body: '<p>sin servidores</p>', url };
    return { body: CONTAINER_LANGS, url };
  };
  const list = await ad23.getStreams(`${BASE}/anime/black-clover/`, { season: 1, episode: 12 }, { fetchPage });

  assert.ok(asked.some((u) => u.includes('/capitulo/black-clover-ep-12/')), 'abre el capítulo 12');
  assert.ok(asked.some((u) => u.includes('container.php?id=D23-37A68F574C25&open=1&lang=SUB')));
  assert.equal(list.length, 4, '3 HLS únicos (el 1080p se repite) + el MP4 directo');
  const hls = list.filter((r) => /\.m3u8/.test(r.url));
  assert.equal(hls.length, 3, 'SUB 720p/1080p + LAT 480p (el 1080p no se duplica)');
  assert.equal(hls[0].source, 'AnimeD23');
  assert.ok(hls.some((r) => r.audio === 'Sub Español'));
  assert.ok(hls.some((r) => r.audio === 'Latino'));
  const mp4 = list.filter((r) => r.kind === 'video');
  assert.equal(mp4.length, 1);
  assert.equal(mp4[0].url, 'https://videos.example.com/black-clover-e12.mp4');
  assert.equal(list.diag.containers, 1);
  ad23.streamCache.clear();
});

test('animed23: sin contenedor enlazado usa los iframes del capítulo', async () => {
  ad23.streamCache.clear();
  ad23.metaCache.clear();
  const chapter = `<html><body><iframe src="https://cdn.example.com/otro/master.m3u8"></iframe>
    <a href="${BASE}/anime/black-clover/">Volver</a></body></html>`;
  const list = await ad23.getStreams(`${BASE}/anime/black-clover/`, { season: 1, episode: 1 }, {
    fetchPage: async (url) => {
      if (url.includes('/anime/')) return { body: ANIME, url };
      return { body: chapter, url };
    },
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].url, 'https://cdn.example.com/otro/master.m3u8');
  assert.equal(list.diag.containers, 0);
  ad23.streamCache.clear();
});

test('animed23: una película usa el primer capítulo de la ficha', async () => {
  ad23.streamCache.clear();
  ad23.metaCache.clear();
  const movie = ANIME.replace('Black Clover', 'Kimetsu no Yaiba Movie 1');
  const player = `<a class="btn" href="${PLAYER}/container.php?id=D23-ABC123&open=1">Abrir reproductor</a>`;
  const list = await ad23.getStreams(`${BASE}/anime/kimetsu-movie/`, { movie: true }, {
    fetchPage: async (url) => {
      if (url.includes('/anime/')) return { body: movie, url };
      if (url.includes('/capitulo/')) return { body: player, url };
      if (url.includes('lang=')) return { body: CONTAINER_SERVERS, url };
      return { body: CONTAINER_LANGS.replace(/D23-37A68F574C25/g, 'D23-ABC123'), url };
    },
  });
  assert.equal(list.diag.episode, `${BASE}/capitulo/black-clover-ep-1/`);
  assert.ok(list.filter((r) => /\.m3u8/.test(r.url)).length >= 1);
  ad23.streamCache.clear();
});

test('animed23: registrada en el pipeline como fuente con películas', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'ad23');
  assert.ok(src, 'falta ad23 en ALL_SOURCES');
  assert.equal(src.supportsMovies, true);
  assert.equal(src.label, 'AnimeD23');
  assert.ok(!pipeline.DEFAULT_SOURCES.includes(src));
});
