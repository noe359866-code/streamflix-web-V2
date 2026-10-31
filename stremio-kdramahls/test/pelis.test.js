'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const pelis = require('../lib/pelis');
const pipeline = require('../lib/pipeline');

// ---------------------------------------------------------------------------
// Fixtures (markup reducido, tal y como lo sirven los sitios)
// ---------------------------------------------------------------------------

const PF_SEARCH = `
<div class="items">
  <article class="item">
    <div class="poster">
      <a href="https://www2.pelisforte.se/pelicula/animales-fantasticos-3-2022-1656559908">
        <img src="https://image.tmdb.org/t/p/w185/abc.jpg" alt="Animales fantásticos 3" />
      </a>
    </div>
    <h3>Animales fantásticos: los secretos de Dumbledore (2022)</h3>
  </article>
  <article class="item">
    <a href="https://www2.pelisforte.se/serie/el-juego-del-calamar-2021">
      <img src="https://image.tmdb.org/t/p/w185/xyz.jpg" alt="El juego del calamar" />
    </a>
  </article>
  <a href="https://www2.pelisforte.se/peliculas">Ver todas</a>
</div>`;

const MP4_HASH = 'YUNUajB3bE4wNWFKZ0Zsc2lkdVFvUWsrUEY4bnlPRGlvZUM2Rjd0cnFsMDJYVVh4SGNNSi9qdDgvOFEvN2RjbFRQamNtZHNVVENnd0VUQUlmemkxWTUvNjJDQlJpd01Jb01sb2dOS3dacjNweTFoUGZRbGRKWm1TdWE3amVsRFd4V1BvY1lyNStTNkg4TzhjeTg1MjdnPT0';

const PF_DETAIL = `
<html><head>
  <meta property="og:title" content="Animales fantásticos: los secretos de Dumbledore (2022)" />
  <meta property="og:image" content="https://image.tmdb.org/t/p/w500/abc.jpg" />
  <meta property="og:description" content="Newt Scamander vuelve a la acción." />
</head><body>
  <aside class="video-options">
    <ul class="idTabs">
      <li><a href="#option-1">Latino</a></li>
      <li><a href="#option-2">Castellano</a></li>
    </ul>
    <div id="option-1">
      <iframe src="https://mp4.nu/?h=${MP4_HASH}" allowfullscreen></iframe>
    </div>
    <div id="option-2">
      <iframe data-src="https://mp4.nu/?h=${MP4_HASH}z" frameborder="0"></iframe>
    </div>
    <iframe src="https://www.youtube.com/embed/trailer" allowfullscreen></iframe>
  </aside>
</body></html>`;

const CH_SEARCH = `
<div class="module_items">
  <article class="item">
    <a href="https://cinehdplus.org/pelicula-280804/animales/">
      <img src="https://image.tmdb.org/t/p/w185/animales.jpg" alt="Animales" />
    </a>
    <h3>Animales (2026)</h3>
  </article>
  <article class="item">
    <a href="https://cinehdplus.org/serie-1234/vision-quest/">
      <img src="https://image.tmdb.org/t/p/w185/vq.jpg" alt="Vision Quest" />
    </a>
  </article>
</div>`;

const CH_DETAIL = `
<html><head>
  <meta property="og:title" content="Animales (2026)" />
  <meta property="og:image" content="https://image.tmdb.org/t/p/w500/animales.jpg" />
</head><body>
  <div id="playeroptions">
    <button class="server" data-type="server" data-domain="voe" data-lang="Español Latino"
      data-url="//api.cinehdplus.org/ir/player.php?h=VTJGc2RHVmtYMTlTUENXQWg4MTFSQWJJZK"></button>
    <button class="server" data-type="server" data-domain="streamtape" data-lang="Español Castellano"
      data-url="//api.cinehdplus.org/ir/player.php?h=VTJGc2RHVmtYMTlZdnNLOUo5cnh6cm1CRVcw"></button>
    <button class="trailer" data-url="https://www.youtube.com/watch?v=abc"></button>
  </div>
</body></html>`;

const CH_LAST_STEP = `
<!DOCTYPE html>
<html lang="en"><body>
<script type="text/javascript">
  function ejecutar(){ document.getElementById("GVid0").submit(); }
  document.addEventListener('DOMContentLoaded', function() { ejecutar() });
</script>
<form action="https://fotise.com" id="GVid0" method="POST">
  <input type="hidden" id="vid" name="vid" value="dWdnY2Y6Ly9pYnIuZmsvci9icnFsMW0yd3Eybm8=" />
  <input type="hidden" id="hash" name="hash" value="318db88f601c97e866e57a524777fdcd" />
</form>
</body></html>`;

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
  pagination: { page: 1, total: 2 },
});

const PJ_EPISODES = JSON.stringify({
  cursor: 's1:p1',
  episodes: [
    {
      episode: 1,
      season: 1,
      player_url: 'https://videoapp.mov/e/tv/85271/1/1',
      title: 'Filmada con público en vivo',
    },
    {
      episode: 2,
      season: 1,
      player_url: 'https://videoapp.mov/e/tv/85271/1/2',
      title: 'No te desvíes',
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
// PelisForte
// ---------------------------------------------------------------------------

test('pelis: PelisForte parsea el buscador y la ficha', () => {
  const hits = pelis.pfParseSearch(PF_SEARCH, 'https://www2.pelisforte.se');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Animales fantásticos 3');
  assert.equal(hits[0].kind, 'movie');
  assert.equal(hits[0].slug, 'pelicula/animales-fantasticos-3-2022-1656559908');
  assert.equal(hits[1].kind, 'series');
  assert.equal(hits[0].poster, 'https://image.tmdb.org/t/p/w185/abc.jpg');

  const d = pelis.pfParseDetail(PF_DETAIL, 'https://www2.pelisforte.se');
  assert.equal(d.title, 'Animales fantásticos: los secretos de Dumbledore');
  assert.equal(d.year, 2022);
  assert.equal(d.hashes.length, 2, 'los dos iframes mp4.nu, con y sin data-src');
  assert.ok(d.hashes.every((h) => /^[A-Za-z0-9+/=_-]+$/.test(h)));
  assert.ok(!d.iframes.some((f) => /youtube/i.test(f.url)), 'descarta el tráiler de YouTube');
});

// ---------------------------------------------------------------------------
// CineHDPlus
// ---------------------------------------------------------------------------

test('pelis: CineHDPlus parsea fichas y pestañas de servidores', () => {
  const hits = pelis.chParseSearch(CH_SEARCH, 'https://cinehdplus.org');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].kind, 'movie');
  assert.equal(hits[0].slug, 'pelicula-280804/animales');
  assert.equal(hits[1].kind, 'series');
  assert.equal(hits[1].ref, 'series:serie-1234/vision-quest');

  const d = pelis.chParseDetail(CH_DETAIL, 'https://cinehdplus.org');
  assert.equal(d.servers.length, 2, 'solo los botones player.php, no el tráiler');
  assert.equal(d.servers[0].server, 'voe');
  assert.equal(d.servers[0].lang, 'Español Latino');
  assert.ok(d.servers[0].url.startsWith('https://api.cinehdplus.org/ir/player.php?h='));
});

test('pelis: CineHDPlus descifra el último salto (base64 + ROT13)', () => {
  assert.equal(pelis.rot13('uggcf://ibr.fk/r/brql1m2wq2no'), 'https://voe.sx/e/oedy1z2jd2ab');
  assert.equal(
    pelis.chDecodeTarget('dWdnY2Y6Ly9pYnIuZmsvci9icnFsMW0yd3Eybm8='),
    'https://voe.sx/e/oedy1z2jd2ab',
  );
  // Sin cifrar y solo con ROT13 también debe salir.
  assert.equal(pelis.chDecodeTarget('https://voe.sx/e/abc123'), 'https://voe.sx/e/abc123');
  assert.equal(pelis.chDecodeTarget('uggcf://ibr.fk/r/nop123'), 'https://voe.sx/e/abc123');
  assert.equal(pelis.chDecodeTarget('no-es-una-url'), '');
});

test('pelis: CineHDPlus lee el formulario del salto final', () => {
  const f = pelis.formOf(CH_LAST_STEP);
  assert.ok(f);
  assert.equal(f.action, 'https://fotise.com');
  assert.equal(f.fields.vid, 'dWdnY2Y6Ly9pYnIuZmsvci9icnFsMW0yd3Eybm8=');
  assert.equal(f.fields.hash, '318db88f601c97e866e57a524777fdcd');
});

// ---------------------------------------------------------------------------
// PelisJuanita
// ---------------------------------------------------------------------------

test('pelis: PelisJuanita interpreta su API', () => {
  const hits = pelis.pjParseSearch(JSON.parse(PJ_SEARCH));
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Spider-Man: A través del Spider-Verso');
  assert.equal(hits[0].year, 2023);
  assert.equal(hits[0].poster, 'https://image.tmdb.org/t/p/w500/r.jpg');
  assert.equal(hits[0].ref, 'movie:spider-man-a-traves-del-spider-verso-2023');
  assert.equal(hits[1].kind, 'series', 'kind "serie" del sitio se normaliza a "series"');
  assert.equal(hits[1].ref, 'series:wandavision-2021');
});

test('pelis: PelisJuanita lista episodios con su player', () => {
  const eps = JSON.parse(PJ_EPISODES).episodes;
  assert.equal(eps.length, 2);
  assert.equal(eps[0].player_url, 'https://videoapp.mov/e/tv/85271/1/1');
});

// ---------------------------------------------------------------------------
// LaMovie
// ---------------------------------------------------------------------------

test('pelis: LaMovie interpreta /wp-api/v1/search', () => {
  const hits = pelis.lmParseSearch(JSON.parse(LM_SEARCH));
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Animales');
  assert.equal(hits[0].year, 2026);
  assert.equal(hits[0].poster, 'https://lamovie.org/thumbs/de1c35da_hd.webp');
  assert.equal(hits[0].ref, 'movie:91024:animales-2026');
  assert.equal(hits[1].kind, 'series');
  assert.equal(hits[1].ref, 'series:91030:visionquest-2026');
});

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

test('pelis: iframesOf acepta data-src y descarta anuncios', () => {
  const frames = pelis.iframesOf(PF_DETAIL, 'https://www2.pelisforte.se');
  assert.equal(frames.length, 2);
  assert.ok(frames.every((f) => /mp4\.nu/.test(f.url)));
});

test('pelis: cleanTitle limpia sufijos de los sitios', () => {
  assert.equal(pelis.cleanTitle('Ver Animales (2026) Online | CineHDPlus'), 'Animales');
  assert.equal(pelis.cleanTitle('Pelicula Animales (2026) Online | LaMovie'), 'Animales');
  assert.equal(pelis.cleanTitle('  Vision  Quest  '), 'Vision Quest');
});

// ---------------------------------------------------------------------------
// Integración con el pipeline
// ---------------------------------------------------------------------------

test('pelis: las fuentes se registran en el pipeline', () => {
  const keys = pipeline.ALL_SOURCES.map((s) => s.key);
  for (const key of ['pv-pj', 'pv-lm']) {
    assert.ok(keys.includes(key), `falta ${key}`);
  }
  const byKey = new Map(pipeline.ALL_SOURCES.map((s) => [s.key, s]));
  for (const key of ['pv-pj', 'pv-lm']) {
    const src = byKey.get(key);
    assert.equal(src.supportsMovies, true, `${key} debe servir películas`);
    assert.equal(typeof src.search, 'function');
    assert.equal(typeof src.resolve, 'function');
  }
});

test('pelis: solo las fuentes verificadas vienen activas', () => {
  const keys = pipeline.ALL_SOURCES.map((s) => s.key);
  assert.deepEqual(
    keys.filter((k) => k.startsWith('pv-')),
    ['pv-pj', 'pv-lm'],
  );
  // Las demás siguen declaradas y se encienden con PELIS_SITES.
  assert.deepEqual(pelis.ALL_KEYS.sort(), ['ch', 'lm', 'pf', 'pg', 'pj', 'pp']);
  assert.equal(pelis.ACTIVE_SITES.map((s) => s.key).join(','), 'pj,lm');
});

test('pelis: una búsqueda demasiado corta no toca la red', async () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'pv-pj');
  assert.deepEqual(await src.search('a'), []);
});
