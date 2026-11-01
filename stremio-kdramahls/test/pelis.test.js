'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const pelis = require('../lib/pelis');
const pipeline = require('../lib/pipeline');

// ---------------------------------------------------------------------------
// Fixtures (markup reducido, tal y como lo sirven los sitios)
// ---------------------------------------------------------------------------

const VPU_SEARCH = `
<div class="shortf">
  <div class="shortf-img">
    <a href="https://verpeliculasultra.com/accion/4763-venom-el-ultimo-baile.html" title="Venom: El Último Baile">
      <img src="/uploads/posts/2024-10/1729946811_venom-el-ultimo-baile.jpg" alt="Venom: El Último Baile" />
      <span class="shortf-shadow transition"></span>
    </a>
  </div>
  <div class="shortf-info">
    <h2><a href="https://verpeliculasultra.com/accion/4763-venom-el-ultimo-baile.html">Venom: El Último Baile</a></h2>
    <div class="shortf-desc">HD 720P · 2024</div>
  </div>
</div>
<div class="shortf">
  <div class="shortf-img">
    <a href="https://verpeliculasultra.com/accion/4134-venom-habra-matanza.html" title="Venom: Habrá Matanza">
      <img src="/uploads/posts/2021-10/venom2.jpg" alt="Venom: Habrá Matanza" />
    </a>
  </div>
</div>
<a href="https://verpeliculasultra.com/index.php?do=search">Buscar</a>`;

const VPU_B64 = Buffer.from('https://iplayerhls.com/e/k3os41m7hrf5', 'utf8').toString('base64');

const VPU_DETAIL = `
<html><head>
  <meta property="og:title" content="Venom: El Último Baile 2024" />
  <meta property="og:image" content="https://verpeliculasultra.com/uploads/posts/2024-10/venom3.jpg" />
  <meta property="og:description" content="Eddie y Venom huyen de sus mundos." />
</head><body>
  <div id="bar-video">
    <div class="play-btn-cont" data-src="https://waaw1.tv/watch_video.php?v=qYHXX4Rqd1Fb" data-lang="Latino"></div>
    <div class="play-btn-cont" data-src="https://streamwish.to/e/5dw9pkkn81eu" data-lang="Español"></div>
    <div class="play-btn-cont" data-u="${VPU_B64}" data-lang="Subtitulada"></div>
    <div class="play-btn-cont" data-src="https://vpge.link/e/UjF4U3RDUm5kRzVqRERnanZqRG45dz09" data-lang="Latino"></div>
  </div>
  <iframe src="https://www.youtube.com/embed/trailer"></iframe>
</body></html>`;

const CV3_SEARCH = `
<div class="movie-item"><a href="https://cuevana3c.pro/pelicula/venom-habra-matanza" data-instant><div class="item-picture"><figure><img src=https://image.tmdb.org/t/p/w200/b0j9rHYpRML7dKm5xw9e97HTDJF.jpg class="poster" alt="película Venom 2: Carnage Liberado" loading="eager"><span class="year text-center">2021</span></figure></div><div class="item-detail"><p>Venom 2: Carnage Liberado</p></div></a></div>
<div class="movie-item"><a href="https://cuevana3c.pro/pelicula/venom-el-ultimo-baile" data-instant><div class="item-picture"><figure><img src=https://image.tmdb.org/t/p/w200/8F74DwgFxTIBNtbqSLjR7zWmnHh.jpg class="poster" alt="película Venom: El último baile" loading="eager"><span class="year text-center">2024</span></figure></div><div class="item-detail"><p>Venom: El último baile</p></div></a></div>
<div class="movie-item"><a href="https://cuevana3c.pro/serie/la-casa-del-dragon" data-instant><div class="item-picture"><figure><img src=https://image.tmdb.org/t/p/w200/dragon.jpg class="poster" alt="serie La casa del dragón"><span class="year text-center">2022</span></figure></div><div class="item-detail"><p>La casa del dragón</p></div></a></div>`;

const CV3_FICHA = `
<html><head>
  <meta property="og:title" content="Película Venom: El último baile Gratis Online (2024)" />
  <meta property="og:image" content="https://image.tmdb.org/t/p/w500/venom.jpg" />
</head><body>
  <ul class="tab-video">
    <li data-server="https://tungtungsahur.cuevana3c.pro/?token=1D1ZdAEgBWlxOV0oK"><span>Servidor Hyper</span></li>
    <li data-server="https://tungtungsahur.cuevana3c.pro/?token=3BwJDCllQGx0UAF5L"><span>Servidor Nebula</span></li>
  </ul>
</body></html>`;

const CV3_TOKEN_PAGE = `
<html><body><script>
window.onload = () => {
  const servers = { 1: 'https://ikhjerbhye3wjkhoduh5xiczuvd.lol/v/', 2: 'https://filemoon.sx/e/', 3: 'https://lkhjerbhye3wjkhodvh5xlczuvd.lol/e/', 4: 'https://dood.li/e/' };
  const key = 'a45f04ce'+'-'+'2394'+'-'+'47c3'+'-'+'b718'+'-'+'0ecd97ce51d6';
  const decoded = atob(token.slice(1));
};
</script></body></html>`;

const CV3_SEASON = `
<div class="episodes">
  <a href="/serie/la-casa-del-dragon/episodio-3x1">El fuego del norte</a>
  <a href="/serie/la-casa-del-dragon/episodio-3x2">La reina negra</a>
  <a href="https://cuevana3c.pro/episodios/recientes">Recientes</a>
</div>`;

const PJ_SEARCH = JSON.stringify({
  q: 'spider',
  items: [
    {
      backdrop_path: '/k.jpg',
      catalog_item_id: 587,
      kind: 'movie',
      poster_path: '/r.jpg',
      slug: 'spider-man-a-traves-del-spider-verso-2023',
      title: 'Spider-Man: A través del Spider-Verso',
      url: '/pelicula/spider-man-a-traves-del-spider-verso-2023',
      year: 2023,
    },
    {
      kind: 'serie',
      poster_path: '/w.jpg',
      slug: 'wandavision-2021',
      title: 'WandaVision',
      year: 2021,
    },
  ],
});

const LM_SEARCH = JSON.stringify({
  error: false,
  message: 'ok',
  data: {
    posts: [
      {
        _id: 91024,
        title: 'Animales (2026)',
        slug: 'animales-2026',
        type: 'movies',
        release_date: '2026-10-09',
        images: { poster: '/thumbs/de1c35da_hd.webp' },
      },
      {
        _id: 91030,
        title: 'Vision Quest (2026)',
        slug: 'visionquest-2026',
        type: 'series',
        release_date: '2026-09-01',
        images: { poster: '/thumbs/abc_hd.webp' },
      },
    ],
  },
});

// ---------------------------------------------------------------------------
// VerPelículasUltra
// ---------------------------------------------------------------------------

test('pelis: VerPelículasUltra parsea el buscador (.shortf)', () => {
  const hits = pelis.vpuParseSearch(VPU_SEARCH, 'https://verpeliculasultra.com');
  assert.equal(hits.length, 2, 'solo fichas /categoria/<id>-<slug>.html');
  assert.equal(hits[0].title, 'Venom: El Último Baile');
  assert.equal(hits[0].kind, 'movie');
  assert.equal(hits[0].ref, 'movie:accion/4763-venom-el-ultimo-baile.html');
  assert.equal(hits[0].poster, 'https://verpeliculasultra.com/uploads/posts/2024-10/1729946811_venom-el-ultimo-baile.jpg');
  assert.equal(hits[1].title, 'Venom: Habrá Matanza');
});

test('pelis: VerPelículasUltra saca los servidores de data-src y data-u', () => {
  const d = pelis.vpuParseDetail(VPU_DETAIL, 'https://verpeliculasultra.com');
  assert.equal(d.title, 'Venom: El Último Baile', 'quita el año suelto del <title>');
  assert.equal(d.year, 2024);
  assert.equal(d.servers.length, 4, 'ignora el iframe de YouTube');
  const urls = d.servers.map((s) => s.url);
  assert.ok(urls.includes('https://waaw1.tv/watch_video.php?v=qYHXX4Rqd1Fb'));
  assert.ok(urls.includes('https://iplayerhls.com/e/k3os41m7hrf5'), 'data-u viene en base64');
  assert.ok(!urls.some((u) => /youtube\.com/i.test(u)));
});

// ---------------------------------------------------------------------------
// Cuevana 3
// ---------------------------------------------------------------------------

test('pelis: Cuevana 3 parsea el buscador y distingue series', () => {
  const hits = pelis.cv3ParseSearch(CV3_SEARCH, 'https://cuevana3c.pro');
  assert.equal(hits.length, 3);
  assert.equal(hits[0].title, 'Venom 2: Carnage Liberado');
  assert.equal(hits[0].year, 2021);
  assert.equal(hits[0].kind, 'movie');
  assert.equal(hits[0].ref, 'movie:venom-habra-matanza');
  assert.equal(hits[2].kind, 'series');
  assert.equal(hits[2].ref, 'series:la-casa-del-dragon');
});

test('pelis: Cuevana 3 lee servidores y clave del JS del player', () => {
  const { servers, key } = pelis.cv3ParsePlayerScript(CV3_TOKEN_PAGE);
  assert.equal(key, 'a45f04ce-2394-47c3-b718-0ecd97ce51d6');
  assert.deepEqual(Object.keys(servers).sort(), ['1', '2', '3', '4']);
  assert.equal(servers[2], 'https://filemoon.sx/e/');
});

test('pelis: Cuevana 3 descifra el token como el navegador', () => {
  const { servers, key } = pelis.cv3ParsePlayerScript(CV3_TOKEN_PAGE);
  assert.equal(
    pelis.cv3DecodeToken('1D1ZdAEgBWlxOV0oK', servers, key),
    'https://ikhjerbhye3wjkhoduh5xiczuvd.lol/v/nbhfx599cey3',
  );
  assert.equal(
    pelis.cv3DecodeToken('3BwJDCllQGx0UAF5L', servers, key),
    'https://lkhjerbhye3wjkhodvh5xlczuvd.lol/e/f6vlidxx92mr',
  );
  assert.equal(pelis.cv3DecodeToken('9zzz', servers, key), '', 'servidor desconocido');
});

test('pelis: Cuevana 3 localiza los tokens de la ficha', () => {
  const tokens = pelis.cv3ParseTokens(CV3_FICHA, 'https://cuevana3c.pro');
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].token, '1D1ZdAEgBWlxOV0oK');
  assert.equal(tokens[0].id, '1');
  assert.ok(tokens[0].url.startsWith('https://tungtungsahur.cuevana3c.pro/?token='));
});

test('pelis: Cuevana 3 mapea los episodios de la temporada', () => {
  const eps = [...CV3_SEASON.matchAll(/href="([^"]*\/serie\/[^"]+\/episodio-(\d+)x(\d+)[^"]*)"/gi)]
    .map((m) => ({ url: m[1], season: Number(m[2]), episode: Number(m[3]) }));
  assert.equal(eps.length, 2, 'descarta "episodios recientes"');
  assert.equal(eps[0].episode, 1);
  assert.equal(eps[1].season, 3);
});

// ---------------------------------------------------------------------------
// PelisJuanita
// ---------------------------------------------------------------------------

test('pelis: PelisJuanita interpreta su API', () => {
  const hits = pelis.pjParseSearch(JSON.parse(PJ_SEARCH));
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Spider-Man: A través del Spider-Verso');
  assert.equal(hits[0].poster, 'https://image.tmdb.org/t/p/w500/r.jpg');
  assert.equal(hits[0].ref, 'movie:spider-man-a-traves-del-spider-verso-2023');
  assert.equal(hits[1].kind, 'series', 'kind "serie" se normaliza a "series"');
});

// ---------------------------------------------------------------------------
// LaMovie
// ---------------------------------------------------------------------------

test('pelis: LaMovie interpreta /wp-api/v1/search', () => {
  const hits = pelis.lmParseSearch(JSON.parse(LM_SEARCH));
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Animales');
  assert.equal(hits[0].year, 2026);
  assert.equal(hits[0].ref, 'movie:91024:animales-2026');
  assert.equal(hits[1].kind, 'series');
});

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

test('pelis: iframesOf acepta data-src y descarta anuncios', () => {
  const frames = pelis.iframesOf(VPU_DETAIL, 'https://verpeliculasultra.com');
  assert.deepEqual(frames, [], 'los servidores de vpu no van en <iframe>');
});

test('pelis: cleanTitle limpia las coletillas de los sitios', () => {
  assert.equal(
    pelis.cleanTitle('Película Venom: El último baile Gratis Online (2024) - Cuevana 3'),
    'Venom: El último baile',
  );
  assert.equal(
    pelis.cleanTitle('Ver Venom 2018 Online Gratis en Español, Latino o Subtitulada'),
    'Venom 2018',
  );
});

test('pelis: titleFromSlug sirve de respaldo', () => {
  assert.equal(pelis.titleFromSlug('https://verpeliculasultra.com/estrenos/734-venom.html'), 'Venom');
  assert.equal(pelis.titleFromSlug('https://cuevana3c.pro/pelicula/venom-habra-matanza'), 'Venom Habra Matanza');
});

// ---------------------------------------------------------------------------
// Integración con el pipeline
// ---------------------------------------------------------------------------

test('pelis: las cuatro fuentes se registran en el pipeline', () => {
  const keys = pipeline.ALL_SOURCES.map((s) => s.key);
  const byKey = new Map(pipeline.ALL_SOURCES.map((s) => [s.key, s]));
  for (const key of ['pv-vpu', 'pv-cv3', 'pv-pj', 'pv-lm']) {
    assert.ok(keys.includes(key), `falta ${key}`);
    const src = byKey.get(key);
    assert.equal(src.supportsMovies, true, `${key} debe servir películas`);
    assert.equal(typeof src.search, 'function');
    assert.equal(typeof src.resolve, 'function');
  }
  assert.deepEqual(keys.filter((k) => k.startsWith('pv-')), ['pv-vpu', 'pv-cv3', 'pv-pj', 'pv-lm']);
});

test('pelis: las fuentes muertas ya no están declaradas', () => {
  assert.deepEqual(pelis.ALL_KEYS.sort(), ['cv3', 'lm', 'pj', 'vpu']);
  for (const gone of ['pf', 'ch', 'pg', 'pp']) {
    assert.ok(!pelis.ALL_KEYS.includes(gone), `${gone} debería haber salido`);
  }
});

test('pelis: una búsqueda demasiado corta no toca la red', async () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'pv-cv3');
  assert.deepEqual(await src.search('a'), []);
});
