'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const crypto = require('node:crypto');

const ct = require('../lib/cartoons');
const pipeline = require('../lib/pipeline');

// ---------------------------------------------------------------------------
// Fixtures (markup reducido tal y como lo sirven los sitios)
// ---------------------------------------------------------------------------

const LC_SEARCH = `
<div class="resultados">
  <a class="resultado" href="/serie/41">
    <img src="/rails/active_storage/representations/proxy/eyJfcmFpbHMi/6319318-l.jpg" alt="Dragon Ball Z" />
    <div class="informacion-serie"><div class="">
      <p class="nombre-serie">Dragon Ball Z</p>
      <span class="marcador marcadorSeries marcador-cartoon">Cartoon Network</span>
    </div></div>
  </a>
  <a href="/serie/40">
    <img data-src="/rails/active_storage/proxy/abc/dragon-ball.jpg" alt="Dragon Ball" />
    <p class="nombre-serie">Dragon Ball</p>
    <span class="marcador marcador-cartoon">Cartoon Network</span>
  </a>
  <a href="/?Categoria_id=1">Categorías</a>
</div>`;

const LC_DETAIL = `
<html><head>
  <meta property="og:title" content="Caballeros del Zodiaco">
  <meta property="og:image" content="/rails/active_storage/proxy/xyz/portada.jpg">
  <meta property="og:description" content="Los caballeros de bronce protegen a Atenea.">
</head><body>
  <h2 class="text-center subtitulo-serie-seccion">Caballeros del Zodiaco
    <span class="marcador marcador-cartoon">Cartoon Network</span></h2>
  <div class="contenedor-informacion-serie"><div class="imagen-serie">
    <img src="/rails/active_storage/proxy/xyz/portada.jpg">
  </div></div>
  <h4 class="subtitulo-serie-seccion"> Temporada 1 </h4>
  <div class="episodio-panel"><ul class="listas-de-episodion">
    <li><a class="active" href="/serie/capitulo/2864?t=1"><span>Capitulo 1-</span> El secuestro de Saori </a></li>
    <li><a href="/serie/capitulo/2865?t=1"><span>Capitulo 2-</span> Los caballeros de bronce </a></li>
  </ul></div>
  <h4 class="subtitulo-serie-seccion"> Temporada 2 </h4>
  <div class="episodio-panel"><ul class="listas-de-episodion">
    <li><a href="/serie/capitulo/9001?t=2"><span>Capitulo 1-</span> El regreso </a></li>
  </ul></div>
</body></html>`;

const LC_EPISODE = `
<html><body>
  <iframe src="https://ok.ru/videoembed/1392690399817" scrolling="no" frameborder="0" allowfullscreen="true"></iframe>
  <iframe src="https://bancadeltempoidea.org/22/724977e08a20f841a618f196b86e5ad6"></iframe>
  <a href="/serie/capitulo/2?t=1">Siguiente</a>
</body></html>`;

const DM_SEARCH = `
<div class="result-item"><article>
  <div class="image"><div class="thumbnail animation-2">
    <a href="https://danimados.cc/series/iron-man/">
      <img src="https://image.tmdb.org/t/p/w92/hVv0.jpg" alt="Iron Man (Anime)" />
      <span class="tvshows">TV</span>
    </a>
  </div></div>
  <div class="details">
    <div class="title"><a href="https://danimados.cc/series/iron-man/">Iron Man (Anime)</a></div>
    <div class="meta"><span class="rating">IMDb 7.4</span><span class="year">2010</span></div>
    <div class="contenido"><p>La serie comienza con la llegada de Tony Stark…</p></div>
  </div>
</article></div>
<div class="result-item"><article>
  <div class="image"><div class="thumbnail animation-2">
    <a href="https://danimados.cc/series/iron-man-aventuras-de-hierro/">
      <img src="https://image.tmdb.org/t/p/w92/91Ig.jpg" alt="Iron Man: Aventuras de hierro" />
      <span class="tvshows">TV</span>
    </a>
  </div></div>
  <div class="details">
    <div class="title"><a href="https://danimados.cc/series/iron-man-aventuras-de-hierro/">Iron Man: Aventuras de hierro</a></div>
    <div class="meta"><span class="year">2009</span></div>
  </div>
</article></div>`;

const DM_DETAIL = `
<html><head>
  <meta property="og:title" content="Ver Iron Man (Anime) Online en Español Latino | Danimados">
  <meta property="og:image" content="https://image.tmdb.org/t/p/w185/hVv0.jpg">
  <meta property="og:description" content="La serie comienza con la llegada de Tony Stark a Japón.">
</head><body>
  <h1>Iron Man (Anime)</h1>
  <a href="https://danimados.cc/genero/action-adventure/">Action &amp; Adventure</a>
  <a href="https://danimados.cc/genero/animacion/">Animación</a>
  <span class="year">2010</span>
  <a href="https://danimados.cc/episodios/iron-man-1x1/">Episodio 1</a>
  <a href="https://danimados.cc/episodios/iron-man-1x2/">Episodio 2</a>
  <a href="https://danimados.cc/episodios/iron-man-1x2/">Episodio 2 (repetido)</a>
</body></html>`;

const DM_EPISODE = `
<div id='playeroptions' class='options scrolling'>
  <ul id='playeroptionsul' class='ajax_mode'>
    <li id='player-option-1' class='dooplay_player_option' data-type='tv' data-post='48381' data-nume='1'>
      <i class='fas fa-play-circle'></i><span class='title'>OkRu</span>
      <span class='flag'><img src='https://danimados.cc/wp-content/themes/dooplay/assets/img/flags/mx.png'></span>
      <span class='loader'></span>
    </li>
    <li id='player-option-2' class='dooplay_player_option' data-type='tv' data-post='48381' data-nume='2'>
      <span class='title'>Streamtape</span>
    </li>
  </ul>
</div>`;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

test('cartoons: cleanTitle quita "Ver", el sufijo del sitio y la coletilla', () => {
  assert.equal(ct.cleanTitle('Ver Iron Man (Anime) Online en Español Latino | Danimados'), 'Iron Man (Anime)');
  assert.equal(ct.cleanTitle('Ver Naruto Online | LACartoons'), 'Naruto');
  assert.equal(ct.cleanTitle('Iron Man | Danimados'), 'Iron Man');
  assert.equal(ct.cleanTitle('  '), '');
});

// ---------------------------------------------------------------------------
// LACartoons
// ---------------------------------------------------------------------------

test('cartoons/lc: el buscador devuelve fichas por id con su categoría', () => {
  const hits = ct.lcParseSearch(LC_SEARCH, 'https://www.lacartoons.com');
  assert.deepEqual(hits.map((h) => h.slug), ['41', '40']);
  assert.equal(hits[0].title, 'Dragon Ball Z');
  assert.equal(hits[0].kind, 'series');
  assert.equal(hits[0].poster, 'https://www.lacartoons.com/rails/active_storage/representations/proxy/eyJfcmFpbHMi/6319318-l.jpg');
  assert.equal(hits[0].category, 'Cartoon Network');
  assert.equal(hits[1].poster, 'https://www.lacartoons.com/rails/active_storage/proxy/abc/dragon-ball.jpg');
  // el enlace de categorías no es una ficha
  assert.ok(hits.every((h) => /^\d+$/.test(h.slug)));
});

test('cartoons/lc: la ficha lista las temporadas con sus capítulos', () => {
  const d = ct.lcParseDetail(LC_DETAIL, 'https://www.lacartoons.com');
  assert.equal(d.title, 'Caballeros del Zodiaco');
  assert.match(d.description, /Atenea/);
  assert.equal(d.poster, 'https://www.lacartoons.com/rails/active_storage/proxy/xyz/portada.jpg');
  assert.deepEqual(d.genres, ['Cartoon Network']);
  assert.deepEqual(d.seasons, [1, 2]);
  assert.deepEqual(d.episodes.map((e) => `${e.season}x${e.episode}`), ['1x1', '1x2', '2x1']);
  assert.equal(d.episodes[0].name, 'El secuestro de Saori');
  // el id de /serie/capitulo/<id> es global: se guarda la ruta real
  assert.equal(d.episodes[0].path, '/serie/capitulo/2864?t=1');
  assert.equal(d.episodes[2].path, '/serie/capitulo/9001?t=2');
});

test('cartoons/lc: el número de capítulo sale de la etiqueta, no del id global', () => {
  const html = `
    <a href="/serie/capitulo/2864?t=1"><span>Capitulo 1-</span> Uno</a>
    <a href="/serie/capitulo/2865?t=1"><span>Capitulo 2-</span> Dos</a>
    <a href="/serie/capitulo/9001?t=2"><span>Capitulo 1-</span> Otra temporada</a>`;
  const eps = ct.lcParseEpisodes(html);
  assert.deepEqual(eps.map((e) => `${e.season}x${e.episode}`), ['1x1', '1x2', '2x1']);
  assert.deepEqual(eps.map((e) => e.chapterId), [2864, 2865, 9001]);
});

test('cartoons/lc: sin etiqueta se numera por orden dentro de la temporada', () => {
  const html = `
    <a href="/serie/capitulo/500?t=1">Piloto</a>
    <a href="/serie/capitulo/501?t=1">Segundo</a>
    <a href="/serie/capitulo/600?t=2">Otra</a>`;
  const eps = ct.lcParseEpisodes(html);
  assert.deepEqual(eps.map((e) => `${e.season}x${e.episode}`), ['1x1', '1x2', '2x1']);
});

test('cartoons/lc: el capítulo expone el iframe del player y descarta la publicidad', () => {
  const embeds = ct.lcParseEmbeds(LC_EPISODE, 'https://www.lacartoons.com');
  assert.deepEqual(embeds.map((e) => e.url), ['https://ok.ru/videoembed/1392690399817']);
  assert.equal(embeds[0].server, 'Ok');
});

test('cartoons/lc: sin iframes no hay embeds', () => {
  assert.deepEqual(ct.lcParseEmbeds('<html><body>sin player</body></html>', 'https://www.lacartoons.com'), []);
});

// ---------------------------------------------------------------------------
// Danimados
// ---------------------------------------------------------------------------

test('cartoons/dm: el buscador lee las tarjetas Dooplay', () => {
  const hits = ct.dmParseSearch(DM_SEARCH, 'https://danimados.cc');
  assert.deepEqual(hits.map((h) => h.slug), ['iron-man', 'iron-man-aventuras-de-hierro']);
  assert.equal(hits[0].title, 'Iron Man (Anime)');
  assert.equal(hits[0].year, 2010);
  assert.equal(hits[0].kind, 'series');
  assert.equal(hits[0].poster, 'https://image.tmdb.org/t/p/w92/hVv0.jpg');
  assert.equal(hits[1].year, 2009);
});

test('cartoons/dm: la ficha saca temporadas, géneros y año', () => {
  const d = ct.dmParseDetail(DM_DETAIL, 'https://danimados.cc', 'iron-man');
  assert.equal(d.title, 'Iron Man (Anime)');
  assert.deepEqual(d.genres, ['Action & Adventure', 'Animación']);
  assert.equal(d.year, 2010);
  assert.deepEqual(d.episodes, [{ season: 1, episode: 1 }, { season: 1, episode: 2 }]);
});

test('cartoons/dm: varias temporadas se separan por SxE', () => {
  const html = `
    <a href="/episodios/iron-man-aventuras-de-hierro-1x1/">1x1</a>
    <a href="/episodios/iron-man-aventuras-de-hierro-2x1/">2x1</a>
    <a href="/episodios/iron-man-aventuras-de-hierro-2x10/">2x10</a>`;
  const eps = ct.dmParseEpisodes(html, 'iron-man-aventuras-de-hierro');
  assert.deepEqual(eps.map((e) => `${e.season}x${e.episode}`), ['1x1', '2x1', '2x10']);
});

test('cartoons/dm: el episodio expone las opciones Dooplay con su servidor', () => {
  const opts = ct.dmParseEmbeds(DM_EPISODE);
  assert.deepEqual(opts.map((o) => `${o.post}/${o.type}/${o.nume}`), ['48381/tv/1', '48381/tv/2']);
  assert.equal(opts[0].server, 'Okru');
  assert.equal(opts[0].lang, 'Latino');
  assert.equal(opts[1].server, 'Streamtape');
});

test('cartoons/dm: el id del post sale del HTML, no del slug', () => {
  const opts = ct.dmParseEmbeds(DM_EPISODE);
  assert.ok(opts.every((o) => /^\d+$/.test(o.post)));
});

// ---------------------------------------------------------------------------
// Embeds -> HLS
// ---------------------------------------------------------------------------

test('cartoons: finishStreams devuelve solo .m3u8 con la temporada y el episodio', async () => {
  const html = `<script>var u = "https://cdn.example.com/hls/master.m3u8";</script>`;
  const list = await ct.finishStreams(
    ct.siteOf('lc'), [], html, 'https://www.lacartoons.com/serie/capitulo/3?t=2', { season: 2, episode: 3 }, {}
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].url, 'https://cdn.example.com/hls/master.m3u8');
  assert.equal(list[0].source, 'LACartoons');
  assert.equal(list[0].season, 2);
  assert.equal(list[0].episode, 3);
  assert.equal(list[0].audio, 'Latino');
  assert.equal(list.diag.hls, 1);
});

test('cartoons: finishStreams deja el motivo cuando no hay reproductores', async () => {
  const list = await ct.finishStreams(
    ct.siteOf('dm'), [], '<html></html>', 'https://danimados.cc/episodios/x-1x1/', { season: 1, episode: 1 }, {}
  );
  assert.equal(list.length, 0);
  assert.equal(list.diag.reason, 'la página no trae reproductores');
});

// ---------------------------------------------------------------------------
// Registro en el pipeline
// ---------------------------------------------------------------------------

test('cartoons: las dos fuentes están registradas y son solo de series', () => {
  const byKey = new Map(pipeline.ALL_SOURCES.map((s) => [s.key, s]));
  for (const key of ['ct-lc', 'ct-dm']) {
    assert.ok(byKey.has(key), `falta ${key}`);
    assert.equal(byKey.get(key).supportsMovies, false);
  }
  assert.equal(byKey.get('ct-lc').label, 'LACartoons');
  assert.equal(byKey.get('ct-dm').label, 'Danimados');
});

test('cartoons: CARTOONS_SITES filtra las fuentes activas', () => {
  assert.deepEqual(ct.ACTIVE_SITES.map((s) => s.key), ['lc', 'dm']);
  assert.equal(ct.siteOf('dm').label, 'Danimados');
  assert.equal(ct.siteOf('desconocido').key, 'lc');
});

test('cartoons: createSource expone la interfaz que espera el pipeline', () => {
  const src = ct.createSource(ct.siteOf('dm'));
  assert.equal(src.key, 'ct-dm');
  assert.equal(src.label, 'Danimados');
  assert.equal(typeof src.searchShows, 'function');
  assert.equal(typeof src.getMeta, 'function');
  assert.equal(typeof src.getStreams, 'function');
});

test('cartoons: search rechaza consultas demasiado cortas sin salir a la red', async () => {
  assert.deepEqual(await ct.searchShows('a', ct.siteOf('lc')), []);
  assert.deepEqual(await ct.searchShows('', ct.siteOf('dm')), []);
});

test('cartoons: el cortacircuitos se puede consultar y reiniciar', () => {
  ct.resetBreakers();
  assert.equal(ct.breakerOpen(ct.siteOf('dm'), 'search'), false);
  ct.resetBreakers();
});

// ---------------------------------------------------------------------------
// CubeEmbed (player nuevo de LACartoons)
// ---------------------------------------------------------------------------

// Clave y IV que usa el player; el fixture se cifra igual que el sitio.
const CB_KEY = Buffer.from('kiemtienmua911ca');
const CB_IV = Buffer.from('1234567890oiuytr');
const cbEncrypt = (obj) => {
  const d = crypto.createCipheriv('aes-128-cbc', CB_KEY, CB_IV);
  return Buffer.concat([d.update(Buffer.from(JSON.stringify(obj))), d.final()]).toString('hex');
};

const CB_PAYLOAD = {
  version: '1788104262',
  title: '001-Aparece un Mini Goku - [Team Drive VIP RETRO].mkv',
  hlsVideoTiktok: '/hls/0vk7unmkIoe2Luc35tptng/cvo/cvam3f5i/x6nczh/tt/master.m3u8',
  subtitle: { es: '/LnpeS7QsujsgjVLEB8_WAg/9dz/sku8pbea/x6nczh/es.vtt#es' },
  delivery: { capacityToken: 'x', status: 'degraded' },
};

test('cartoons/cb: reconoce el código del embed y descarta otros players', () => {
  assert.equal(ct.cbCode('https://cubeembed.rpmvid.com/#dkwyp'), 'dkwyp');
  assert.equal(ct.cbCode('https://cubeembed.rpmvid.com/?id=fm8vz'), 'fm8vz');
  assert.equal(ct.cbCode('https://ok.ru/videoembed/1392690399817'), '');
  assert.equal(ct.cbCode(''), '');
});

test('cartoons/cb: descifra el JSON del player (AES-128-CBC)', () => {
  const p = ct.cbParseVideo(cbEncrypt(CB_PAYLOAD));
  assert.equal(p.title, CB_PAYLOAD.title);
  assert.deepEqual(p.paths, [{ key: 'hlsVideoTiktok', path: CB_PAYLOAD.hlsVideoTiktok }]);
  assert.deepEqual(p.subtitles, [
    { lang: 'es', url: 'https://cubeembed.rpmvid.com/LnpeS7QsujsgjVLEB8_WAg/9dz/sku8pbea/x6nczh/es.vtt' },
  ]);
});

test('cartoons/cb: rechaza respuestas que no vienen cifradas', () => {
  assert.throws(() => ct.cbDecrypt('{"error": "nope"}'), /no parece cifrada/);
  assert.throws(() => ct.cbDecrypt(''), /no parece cifrada/);
});

test('cartoons/cb: del maestro saca una variante por calidad, la de más bitrate', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="Español",URI="index-f1-a1.m3u8?v="',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    'index-f1-v1.m3u8?v=',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360',
    'index-f1-v1b.m3u8?v=',
    '#EXT-X-STREAM-INF:BANDWIDTH=4800000,RESOLUTION=1920x1080',
    'index-f1-v2.m3u8?v=',
  ].join('\n');
  const v = ct.cbParseMaster(master, 'https://cubeembed.rpmvid.com/hls/abc/tt/master.m3u8');
  assert.deepEqual(v.map((x) => x.quality), ['1080p', '360p']);
  assert.equal(v[1].url, 'https://cubeembed.rpmvid.com/hls/abc/tt/index-f1-v1b.m3u8?v=');
});
