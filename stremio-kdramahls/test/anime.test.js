'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const anime = require('../lib/anime');
const pipeline = require('../lib/pipeline');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

// ---------------------------------------------------------------------------
// Fixtures (markup reducido tal y como lo sirven los sitios)
// ---------------------------------------------------------------------------

const LAT_SEARCH = `
<div class="row">
  <div class="col-6 col-md-4 col-lg-3 mb-4">
    <a href="https://latanime.org/anime/black-clover-latino">
      <img class="img-fluid2" data-src="https://latanime.org/assets/img/serie/black-clover.webp" alt="Black Clover Latino">
      <div class="seriedetails">
        <h3 style="text-transform: capitalize;" class="my-1">Black Clover Latino</h3>
        <div style="display:flex;justify-content:space-between">
          <span class="opacity-75">Latino</span><span class="opacity-75">2017</span>
        </div>
      </div>
    </a>
  </div>
  <div class="col-6 col-md-4 col-lg-3 mb-4">
    <a href="https://latanime.org/anime/boruto-latino">
      <img class="img-fluid2" data-src="https://latanime.org/assets/img/serie/boruto.webp" alt="Boruto Latino">
      <div class="seriedetails">
        <h3 class="my-1">Boruto Latino</h3>
        <span class="opacity-75">Latino</span>
      </div>
    </a>
  </div>
  <a href="https://latanime.org/animes?letra=B">Ver más</a>
</div>`;

const LAT_DETAIL = `
<html><head>
  <meta property="og:title" content="Ver Black Clover Latino Online">
  <meta property="og:image" content="https://latanime.org/assets/img/serie/black-clover.webp">
  <meta property="og:description" content="Asta y Yuno son dos huérfanos criados juntos.">
</head><body>
  <div class="col-lg-9 col-md-8">
    <h2>Black Clover Latino</h2>
    <h3 class="fs-6 text-light opacity-75"></h3>
    <div class="my-2"><span class="span-tiempo fs-6">Estreno: 13 de Agosto de 2018</span></div>
    <p>Episodios: 3</p>
    <a href="https://latanime.org/genero/accion"><div class="btn">Acción</div></a>,
    <a href="https://latanime.org/genero/fantasia"><div class="btn">Fantasía</div></a>
    <div class="row"><div class="col"><div class="row">
      <div class="col-6"><a href="https://latanime.org/ver/black-clover-latino-episodio-1">- Capitulo 1</a></div>
      <div class="col-6"><a href="https://latanime.org/ver/black-clover-latino-episodio-2">- Capitulo 2</a></div>
      <div class="col-6"><a href="https://latanime.org/ver/black-clover-latino-episodio-3">- Capitulo 3</a></div>
    </div></div></div>
  </div>
</body></html>`;

const LAT_EPISODE = `
<h2 class="mojon4 my-3">Black Clover Latino - 1</h2>
<ul class="cap_repro d-flex flex-wrap">
  <li id="play-video"><a class="play-video repro-item cap" data-player="${b64('https://filemoon.sx/e/e874s2obtx9d')}">filemoon</a></li>
  <li id="play-video"><a class="play-video repro-item cap" data-player="${b64('https://doodstream.com/e/zfqr2u0r47fv')}">doodstream</a></li>
  <li id="play-video"><a class="play-video repro-item cap" data-player="${b64('https://lulustream.com/e/64nyz7qolsl3')}">lulustream</a></li>
  <li id="play-video"><a class="play-video repro-item cap" data-player="${b64('https://ok.ru/videoembed/8409369873118')}">ok</a></li>
</ul>
<div class="player" data-key="${b64('https://latanime.org/reproductor?url=')}">
  <div id="videoLoading"></div>
</div>`;

const AJ_SEARCH = `
<div class="grid">
  <a class="card" href="https://animejara.com/anime/naruto/">
    <img src="https://animejara.com/wp-content/uploads/2026/07/naruto.webp" alt="Naruto">
    <div class="card-body"><strong>Naruto</strong>
      <span class="badge">2002</span><span class="badge">Latino</span><span class="badge">Japonés</span>
    </div>
  </a>
  <a class="card" href="https://animejara.com/anime/boruto-naruto-next-generations/">
    <img data-src="https://animejara.com/wp-content/uploads/2026/07/boruto.webp" alt="Boruto: Naruto Next Generations">
    <div class="card-body"><strong>Boruto: Naruto Next Generations</strong><span class="badge">2017</span></div>
  </a>
  <a class="card" href="https://animejara.com/movie/boruto-naruto-the-movie/">
    <img src="https://animejara.com/wp-content/uploads/2026/07/boruto-movie.webp" alt="Boruto: Naruto the Movie">
    <div class="card-body"><strong>Boruto: Naruto the Movie</strong><span class="badge">2015</span></div>
  </a>
</div>
<a href="https://animejara.com/catalogo/?tipo=pelicula">Películas</a>`;

const AJ_DETAIL = `
<html><head>
  <meta property="og:title" content="Naruto | AnimeJara">
  <meta property="og:description" content="Naruto Uzumaki (2002).">
  <meta property="og:image" content="https://animejara.com/wp-content/uploads/2026/07/naruto.webp">
</head><body>
  <h1>Naruto</h1>
  <p>Episodios: 220</p>
  <script>
    const TEMPORADAS_DATA = [{"temporada":1,"episodios":[{"numero":1},{"numero":2}]}];
  </script>
  <a href="https://animejara.com/episode/naruto-1x1/">1x1</a>
  <a href="https://animejara.com/episode/naruto-1x2/">1x2</a>
  <a href="https://animejara.com/episode/naruto-1x3/">1x3</a>
</body></html>`;

const AJ_EPISODE = `
<html><body>
  <h1>Naruto 1×1</h1>
  <iframe id="iframe-video" src="https://multiplayer.streamhj.top/player/multiplayer/embed1.php?idanime=2087&amp;idcapitulo=1" frameborder="0" allowfullscreen></iframe>
  <script>
    const enlaces = ["https:\\/\\/multiplayer.streamhj.top\\/player\\/multiplayer\\/embed1.php?idanime=2087&idcapitulo=1","https:\\/\\/multiplayer.streamhj.top\\/player\\/multiplayer\\/embed2.php?idanime=2087&idcapitulo=1"];
  </script>
</body></html>`;

const AJ_PLAYER = `
<html><body>
  <ul id="logo-list">
    <li class='' onclick="playVideo(&quot;https://bysekoze.com/e/ipt3u87cxk3f&quot;)"><span class="nombre-server">Byse</span></li>
    <li class='' onclick="playVideo(&quot;https://nyuu.streamhj.top/player/e/v/go.php?v=https://www.yourupload.com/embed/Apa3qKO06fAW&quot;)"><span class="nombre-server">YourUpload</span></li>
    <li class='' onclick="playVideo(&quot;https://ok.ru/videoembed/4787623037612&quot;)"><span class="nombre-server">Ok</span></li>
  </ul>
</body></html>`;

const IA_SEARCH = `
<div class="fs-grid">
  <a href="https://infinityanime.net/black-clover-2nd-season/">
    <img src="https://infinityanime.net/wp-content/uploads/2026/09/bx195604.webp" alt="Black Clover 2nd Season">
    <h3>Black Clover 2nd Season</h3><span class="fs-badge">2026</span>
  </a>
  <a href="https://infinityanime.net/black-torch/">
    <img src="https://infinityanime.net/wp-content/uploads/2026/09/black-torch.webp" alt="Black Torch">
    <h3>Black Torch</h3>
  </a>
  <a href="https://infinityanime.net/directorio/"><h3>Directorio</h3></a>
  <a href="https://infinityanime.net/calendario/"><h3>Calendario</h3></a>
</div>`;

const IA_DETAIL = `
<html><head>
  <meta property="og:title" content="Black Clover 2nd Season Ver anime online">
  <meta property="og:image" content="https://infinityanime.net/wp-content/uploads/2026/09/bx195604.webp">
</head><body>
  <h1>Black Clover 2nd Season</h1>
  <div class="fs-single__syn" data-fs-readmore><p>Segunda temporada de black clover</p></div>
  <a class="fs-eprow" data-num="2" href="https://infinityanime.net/black-clover-2nd-season/episodio-2/"><span class="fs-eprow__num">Episodio 2</span></a>
  <a class="fs-eprow" data-num="1" href="https://infinityanime.net/black-clover-2nd-season/episodio-1/"><span class="fs-eprow__num">Episodio 1</span></a>
  <div class="fs-info-row"><span class="fs-info-row__k">Emitido</span><span class="fs-info-row__v">2026-10-03</span></div>
</body></html>`;

const IA_EPISODE = `
<main class="fs-watch__main">
  <h1 class="fs-watch__h1">Black Clover 2nd Season — Capítulo 1<span class="fs-watch__eptitle">Comienza la guerra</span></h1>
  <div class="fs-player" data-fs-player>
    <iframe id="fs-player-frame" data-src="https://byseraguci.com/e/iwyc8pami63f" allowfullscreen loading="lazy"></iframe>
  </div>
  <div class="fs-servers">
    <div class="fs-servers__row">
      <span class="fs-servers__label fs-servers__label--sub">Sub:</span>
      <button type="button" class="fs-server is-active" data-embed="https://byseraguci.com/e/iwyc8pami63f">filemoon</button>
      <button type="button" class="fs-server" data-embed="https://play.abyssplayer.com/OHoKjKvSU">abyss</button>
      <button type="button" class="fs-server" data-embed="https://vidara.so/e/if12iyKLfAjFy">vidara</button>
      <button type="button" class="fs-server" data-embed="https://www.mp4upload.com/embed-a1k3z52a49wa.html">mp4upload</button>
    </div>
    <div class="fs-servers__row">
      <span class="fs-servers__label fs-servers__label--dub">Dub:</span>
      <button type="button" class="fs-server" data-embed="https://streamtape.com/e/014o2DP3mjHeYk/">streamtape</button>
    </div>
  </div>
</main>`;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

test('anime: decodeB64 acepta Base64 estándar y urlsafe', () => {
  assert.equal(anime.decodeB64(b64('https://filemoon.sx/e/abc')), 'https://filemoon.sx/e/abc');
  const urlsafe = Buffer.from('https://ok.ru/videoembed/1').toString('base64url');
  assert.equal(anime.decodeB64(urlsafe), 'https://ok.ru/videoembed/1');
  assert.equal(anime.decodeB64('no-es-base64!!'), '');
  assert.equal(anime.decodeB64(''), '');
});

test('anime: cleanTitle quita "Ver", el sufijo del sitio y la coletilla', () => {
  assert.equal(anime.cleanTitle('Ver Black Clover Latino Online | Latanime'), 'Black Clover Latino');
  assert.equal(anime.cleanTitle('Naruto | AnimeJara'), 'Naruto');
  assert.equal(anime.cleanTitle('Black Clover 2nd Season Ver anime online'), 'Black Clover 2nd Season');
  assert.equal(anime.cleanTitle('  '), '');
});

test('anime: langFromText distingue latino, castellano, sub y dub', () => {
  assert.equal(anime.langFromText('Black Clover Latino'), 'Latino');
  assert.equal(anime.langFromText('Castellano'), 'Castellano');
  assert.equal(anime.langFromText('Japonés subtitulado'), 'Subtitulado');
  assert.equal(anime.langFromText('Dub:'), 'Latino');
  assert.equal(anime.langFromText('2017'), '');
});

// ---------------------------------------------------------------------------
// Latanime
// ---------------------------------------------------------------------------

test('anime/lat: el buscador devuelve fichas con carátula e idioma', () => {
  const hits = anime.latParseSearch(LAT_SEARCH, 'https://latanime.org');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].slug, 'black-clover-latino');
  assert.equal(hits[0].title, 'Black Clover Latino');
  assert.equal(hits[0].kind, 'series');
  assert.equal(hits[0].ref, 'black-clover-latino');
  assert.equal(hits[0].lang, 'Latino');
  assert.equal(hits[0].poster, 'https://latanime.org/assets/img/serie/black-clover.webp');
  // los enlaces de navegación (/animes?letra=) no son fichas
  assert.ok(hits.every((h) => h.slug !== 'animes'));
});

test('anime/lat: la ficha trae título, sinopsis, año, géneros y episodios', () => {
  const d = anime.latParseDetail(LAT_DETAIL, 'https://latanime.org');
  assert.equal(d.title, 'Black Clover Latino');
  assert.match(d.description, /Asta y Yuno/);
  assert.equal(d.year, 2018);
  assert.deepEqual(d.genres, ['Acción', 'Fantasía']);
  assert.equal(d.declared, 3);
  assert.deepEqual(d.episodes.map((e) => e.episode), [1, 2, 3]);
  assert.ok(d.episodes.every((e) => e.season === 1 && e.slug === 'black-clover-latino'));
});

test('anime/lat: el episodio expone cada data-player en Base64 y el reproductor propio', () => {
  const p = anime.latParseEpisode(LAT_EPISODE);
  assert.deepEqual(p.embeds.map((e) => e.url), [
    'https://filemoon.sx/e/e874s2obtx9d',
    'https://doodstream.com/e/zfqr2u0r47fv',
    'https://lulustream.com/e/64nyz7qolsl3',
    'https://ok.ru/videoembed/8409369873118',
  ]);
  assert.equal(p.embeds[0].server, 'Filemoon');
  assert.equal(p.embeds[2].server, 'LuluStream');
  assert.equal(p.proxy, 'https://latanime.org/reproductor?url=');
});

test('anime/lat: ignora data-player que no decodifica a una URL', () => {
  const html = `<a data-player="${b64('javascript:alert(1)')}">x</a>
                <a data-player="${b64('https://voe.sx/e/abc')}">voe</a>`;
  const p = anime.latParseEpisode(html);
  assert.deepEqual(p.embeds.map((e) => e.url), ['https://voe.sx/e/abc']);
});

// ---------------------------------------------------------------------------
// AnimeJara
// ---------------------------------------------------------------------------

test('anime/aj: el catálogo separa series y películas', () => {
  const hits = anime.ajParseSearch(AJ_SEARCH, 'https://animejara.com');
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((h) => `${h.kind}:${h.slug}`), [
    'series:naruto',
    'series:boruto-naruto-next-generations',
    'movie:boruto-naruto-the-movie',
  ]);
  assert.equal(hits[0].year, 2002);
  assert.equal(hits[0].poster, 'https://animejara.com/wp-content/uploads/2026/07/naruto.webp');
  assert.equal(hits[1].poster, 'https://animejara.com/wp-content/uploads/2026/07/boruto.webp');
  // El enlace del filtro de películas no es una ficha
  assert.ok(hits.every((h) => !/^catalogo/.test(h.slug)));
});

test('anime/aj: la ficha saca episodios de /episode/<slug>-SxE y el total declarado', () => {
  const d = anime.ajParseDetail(AJ_DETAIL, 'https://animejara.com', 'series');
  assert.equal(d.title, 'Naruto');
  assert.equal(d.year, 2002);
  assert.equal(d.declared, 220);
  assert.deepEqual(d.episodes, [
    { season: 1, episode: 1 },
    { season: 1, episode: 2 },
    { season: 1, episode: 3 },
  ]);
  assert.equal(anime.ajEpisodeCount('<p>Episodios: 12</p>'), 12);
  assert.equal(anime.ajEpisodeCount('<p>Sin datos</p>'), 0);
});

test('anime/aj: el episodio usa `const enlaces` y descarta duplicados', () => {
  const embeds = anime.ajParseEmbeds(AJ_EPISODE);
  assert.deepEqual(embeds.map((e) => e.url), [
    'https://multiplayer.streamhj.top/player/multiplayer/embed1.php?idanime=2087&idcapitulo=1',
    'https://multiplayer.streamhj.top/player/multiplayer/embed2.php?idanime=2087&idcapitulo=1',
  ]);
});

test('anime/aj: las películas leen `movieLinks`', () => {
  const html = `<script>const movieLinks = ["https:\\/\\/multiplayer.streamhj.top\\/player\\/multiplayer\\/embed1.php?idanime=99&idcapitulo=1"];</script>`;
  assert.deepEqual(anime.ajParseEmbeds(html).map((e) => e.url), [
    'https://multiplayer.streamhj.top/player/multiplayer/embed1.php?idanime=99&idcapitulo=1',
  ]);
});

test('anime/aj: los players intermedios no se abren dos veces si no lo son', async () => {
  const embed = { url: 'https://filemoon.sx/e/abc', server: 'Filemoon', lang: '' };
  const out = await anime.expandPlayerPage(anime.siteOf('aj'), embed, 'https://animejara.com/episode/x-1x1/');
  assert.deepEqual(out, [embed]);
});

// ---------------------------------------------------------------------------
// InfinityAnime
// ---------------------------------------------------------------------------

test('anime/ia: el directorio devuelve fichas y descarta páginas del sitio', () => {
  const hits = anime.iaParseSearch(IA_SEARCH, 'https://infinityanime.net');
  assert.deepEqual(hits.map((h) => h.slug), ['black-clover-2nd-season', 'black-torch']);
  assert.equal(hits[0].title, 'Black Clover 2nd Season');
  assert.equal(hits[0].lang, 'Subtitulado');
  assert.equal(hits[0].poster, 'https://infinityanime.net/wp-content/uploads/2026/09/bx195604.webp');
});

test('anime/ia: la ficha ordena los fs-eprow por número', () => {
  const d = anime.iaParseDetail(IA_DETAIL, 'https://infinityanime.net');
  assert.equal(d.title, 'Black Clover 2nd Season');
  assert.match(d.description, /Segunda temporada/);
  assert.equal(d.year, 2026);
  assert.deepEqual(d.episodes.map((e) => e.episode), [1, 2]);
});

test('anime/ia: los servidores se agrupan por Sub/Dub y el idioma se propaga', () => {
  const embeds = anime.iaParseEmbeds(IA_EPISODE);
  assert.deepEqual(embeds.map((e) => e.url), [
    'https://byseraguci.com/e/iwyc8pami63f',
    'https://play.abyssplayer.com/OHoKjKvSU',
    'https://vidara.so/e/if12iyKLfAjFy',
    'https://www.mp4upload.com/embed-a1k3z52a49wa.html',
    'https://streamtape.com/e/014o2DP3mjHeYk/',
  ]);
  assert.deepEqual(embeds.map((e) => e.lang), [
    'Subtitulado', 'Subtitulado', 'Subtitulado', 'Subtitulado', 'Latino',
  ]);
  assert.equal(embeds[0].server, 'Filemoon');
});

test('anime/ia: un solo servidor sin rótulo sigue saliendo', () => {
  const html = `<button class="fs-server" data-embed="https://vidara.so/e/x">vidara</button>`;
  const embeds = anime.iaParseEmbeds(html);
  assert.deepEqual(embeds.map((e) => e.url), ['https://vidara.so/e/x']);
  assert.equal(embeds[0].lang, 'Subtitulado');
});

// ---------------------------------------------------------------------------
// Embeds -> HLS
// ---------------------------------------------------------------------------

test('anime: finishStreams devuelve solo .m3u8 (m3u8 suelto en la página)', async () => {
  const html = `<script>var src = "https://cdn.example.com/hls/master.m3u8";</script>`;
  const list = await anime.finishStreams(
    anime.siteOf('ia'), [], html, 'https://infinityanime.net/x/episodio-1/', { season: 1, episode: 1 }, {}
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].url, 'https://cdn.example.com/hls/master.m3u8');
  assert.equal(list[0].source, 'InfinityAnime');
  assert.equal(list[0].season, 1);
  assert.equal(list[0].episode, 1);
  assert.equal(list.diag.hls, 1);
});

test('anime: finishStreams deja diagnóstico cuando no hay reproductores', async () => {
  const list = await anime.finishStreams(
    anime.siteOf('lat'), [], '<html></html>', 'https://latanime.org/ver/x-episodio-1', { season: 1, episode: 1 }, {}
  );
  assert.equal(list.length, 0);
  assert.equal(list.diag.reason, 'la página no trae reproductores');
  assert.equal(list.diag.hls, 0);
});

test('anime: una película no etiqueta episodio', async () => {
  const html = `<script>const f="https://cdn.example.com/movie/index.m3u8";</script>`;
  const list = await anime.finishStreams(
    anime.siteOf('aj'), [], html, 'https://animejara.com/movie/boruto/', { movie: true, season: 1, episode: 1 }, {}
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].episode, null);
  assert.equal(list[0].season, 1);
});

// ---------------------------------------------------------------------------
// Registro en el pipeline
// ---------------------------------------------------------------------------

test('anime: las tres fuentes están registradas en el pipeline', () => {
  const keys = pipeline.ALL_SOURCES.map((s) => s.key);
  for (const key of ['an-lat', 'an-aj', 'an-ia']) {
    assert.ok(keys.includes(key), `falta ${key}`);
  }
  assert.equal(pipeline.ALL_SOURCES.length, 11);
});

test('anime: solo AnimeJara anuncia películas', () => {
  const byKey = new Map(pipeline.ALL_SOURCES.map((s) => [s.key, s]));
  assert.equal(byKey.get('an-aj').supportsMovies, true);
  assert.equal(byKey.get('an-lat').supportsMovies, false);
  assert.equal(byKey.get('an-ia').supportsMovies, false);
  assert.equal(byKey.get('an-aj').label, 'AnimeJara');
});

test('anime: ANIME_SITES filtra las fuentes activas', () => {
  assert.deepEqual(anime.ACTIVE_SITES.map((s) => s.key), ['lat', 'aj', 'ia']);
  assert.deepEqual(anime.SITES.map((s) => s.key), ['lat', 'aj', 'ia']);
  assert.equal(anime.siteOf('ia').label, 'InfinityAnime');
  assert.equal(anime.siteOf('desconocido').key, 'lat');
});

test('anime: createSource expone la interfaz que espera el pipeline', () => {
  const src = anime.createSource(anime.siteOf('lat'));
  assert.equal(src.key, 'an-lat');
  assert.equal(src.label, 'Latanime');
  assert.equal(typeof src.searchShows, 'function');
  assert.equal(typeof src.getMeta, 'function');
  assert.equal(typeof src.getStreams, 'function');
  assert.equal(typeof src.getMovieStreams, 'function');
});

test('anime: search rechaza consultas demasiado cortas sin salir a la red', async () => {
  assert.deepEqual(await anime.searchShows('a', anime.siteOf('lat')), []);
  assert.deepEqual(await anime.searchShows('', anime.siteOf('aj')), []);
});

test('resolvers: Vidara se clasifica aparte y se saca su código', () => {
  const res = require('../lib/resolvers');
  assert.equal(res.classify('vidara.so'), 'vidara');
  assert.equal(res.classify('play.abyssplayer.com'), 'generic');
  assert.equal(res.vidaraCode('https://vidara.so/e/if12iyKLfAjFy'), 'if12iyKLfAjFy');
  assert.equal(res.vidaraCode('https://vidara.so/e/abcd?filecode=zzz12345'), 'abcd');
  assert.equal(res.vidaraCode('https://vidara.so/e/?filecode=zzz12345'), 'zzz12345');
  assert.equal(res.vidaraCode('https://vidara.so/'), null);
});

test('anime: el cortacircuitos es por sitio y se puede reiniciar', () => {
  anime.resetBreakers();
  assert.equal(anime.breakerOpen(anime.siteOf('aj'), 'content'), false);
  anime.resetBreakers();
});
