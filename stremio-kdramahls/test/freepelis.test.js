'use strict';

/**
 * FreePelis: buscador, URL de ficha/episodio, parser del player y enlace
 * externo. El sitio NO publica HLS hoy; los tests usan HTML inyectado, sin red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const fpl = require('../lib/freepelis');
const pipeline = require('../lib/pipeline');
const { toStream } = require('../addon');

const MOVIE_REF = 'https://freepelis.com/pelicula/parasite_E434497/';
const SERIES_REF = 'https://freepelis.com/serie/breaking-bad_U1396/';

const SEARCH_HTML = `
<div class=row><div class=col><div class="card border-0 shadow">
<a href=/pelicula/parasite_E434497/ class="rounded poster"><picture>
<source type=image/jpeg data-srcset="https://i2.wp.com/image.tmdb.org/t/p/w185/x.jpg?resize=160,240">
<img src="data:image/svg+xml,PHN2Zy8+" data-src=https://i2.wp.com/image.tmdb.org/t/p/w185/x.jpg?resize=200,300 width=200 height=300 class="lazy card-img-top" alt="Ver Parasite Online película completa gratis en Pelisplus HD">
</picture></a></div></div>
<div class=col><a href=/serie/breaking-bad_U1396/ class="rounded poster">
<img data-src=https://i2.wp.com/image.tmdb.org/t/p/w185/y.jpg alt="Ver Breaking Bad Online completa gratis en HD Pelisplus">
</a></div>
<a href=/pelicula/parasite_E434497/ class="rounded poster"><img alt="Ver Parasite Online película completa gratis en Pelisplus HD"></a>
<a href=/pelicula/otra_EN4Kqb9/></a>
`;

/** Reproductor real del sitio: solo MP4 de muestra + scripts de anuncios. */
const PLAYER_MP4 = `
<video id="my-video" class="video-js" controls poster="https://i2.wp.com/image.tmdb.org/t/p/w780/x.jpg">
<source src="https://streamx.me/8277813/m3tr0g0ldw1n.mp4?parasite" type="video/mp4" label="480p">
<source src="https://streamx.me/8277813/m3tr0g0ldw1n.mp4?parasite" type="video/mp4" label="720p">
</video>
<script src="https://vjs.zencdn.net/8.5.2/video.min.js"></script>
<script data-src="//interlinecustomroofingllc.com/3987bd8e/invoke.js"></script>
<script>var player=videojs("my-video");player.src({src:"https://streamx.me/8277813/m3tr0g0ldw1n.mp4?parasite",type:"video/mp4"});</script>
<script>var myPlayer=videojs("my-video");var pausetime=4;myPlayer.on("timeupdate",function(){});</script>
`;

test('freepelis: parsea las tarjetas del buscador (minificado, sin comillas)', () => {
  const hits = fpl.parseSearch(SEARCH_HTML, 'https://freepelis.com/?s=parasite');
  assert.equal(hits.length, 3, 'dedupe por URL');
  const movie = hits.find((h) => h.kind === 'movie');
  const series = hits.find((h) => h.kind === 'series');
  assert.equal(movie.title, 'Parasite');
  assert.equal(movie.ref, MOVIE_REF);
  assert.equal(movie.slug, 'parasite_E434497');
  assert.ok(movie.poster.includes('image.tmdb.org'));
  assert.equal(series.title, 'Breaking Bad');
  assert.equal(series.ref, SERIES_REF);
  assert.equal(hits[2].title, 'otra', 'sin alt usa el slug');
});

test('freepelis: construye la ficha de película y de episodio', () => {
  assert.equal(fpl.playerUrl(MOVIE_REF, { movie: true }), `${MOVIE_REF}?vod=1080p`);
  assert.equal(
    fpl.playerUrl(SERIES_REF, { season: 1, episode: 3 }),
    `${SERIES_REF}temporada/1/capitulo/3/?vod=1080p`
  );
  assert.equal(fpl.detailUrl(MOVIE_REF, { movie: true }), MOVIE_REF);
  assert.equal(fpl.playerUrl('', { movie: true }), '');
  assert.equal(
    fpl.playerUrl(`${SERIES_REF}?x=1`, { season: 2, episode: 8 }),
    `${SERIES_REF}temporada/2/capitulo/8/?vod=1080p`
  );
});

test('freepelis: el player real no tiene HLS (solo MP4 de muestra)', () => {
  const parsed = fpl.parsePlayer(PLAYER_MP4, MOVIE_REF);
  assert.deepEqual(parsed.hls, []);
  assert.deepEqual(parsed.embeds, [], 'los scripts de anuncios se descartan');
  assert.ok(parsed.videos.length >= 1);
  assert.ok(parsed.videos[0].includes('.mp4'));
});

test('freepelis: si el sitio publica .m3u8, el parser lo detecta', () => {
  const html = '<video><source src="https://cdn.test/hls/master.m3u8" type="application/x-mpegURL"></video>'
    + '<iframe data-src="https://player.test/e/abc"></iframe>';
  const parsed = fpl.parsePlayer(html, MOVIE_REF);
  assert.deepEqual(parsed.hls, ['https://cdn.test/hls/master.m3u8']);
  assert.deepEqual(parsed.embeds, ['https://player.test/e/abc']);
});

test('freepelis: getStreams devuelve el enlace externo aunque la ficha falle', async () => {
  fpl.streamCache.clear();
  const original = process.env.FREEPELIS_EXTERNAL;
  delete process.env.FREEPELIS_EXTERNAL;
  try {
    const list = await fpl.getStreams(MOVIE_REF, { movie: true }, {
      fetchPage: async () => { throw new Error('sin red en el test'); },
    });
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, 'external');
    assert.equal(list[0].externalUrl, `${MOVIE_REF}?vod=1080p`);
    assert.equal(list[0].source, 'FreePelis');
    assert.equal(list[0].url, undefined, 'no finge ser un .m3u8');
  } finally {
    if (original === undefined) delete process.env.FREEPELIS_EXTERNAL;
    else process.env.FREEPELIS_EXTERNAL = original;
    fpl.streamCache.clear();
  }
});

test('freepelis: getStreams emite HLS + enlace externo cuando hay .m3u8', async () => {
  fpl.streamCache.clear();
  const list = await fpl.getStreams(SERIES_REF, { season: 1, episode: 1 }, {
    fetchPage: async () => ({
      body: '<video><source src="https://cdn.test/serie/master.m3u8"></video>',
      url: `${SERIES_REF}temporada/1/capitulo/1/?vod=1080p`,
    }),
  });
  assert.equal(list.filter((r) => r.url).length, 1);
  assert.equal(list.filter((r) => r.kind === 'external').length, 1);
  assert.ok(list.find((r) => r.url).headers.Referer.includes('freepelis.com'));
  fpl.streamCache.clear();
});

test('freepelis: FREEPELIS_EXTERNAL=0 apaga el enlace', async () => {
  fpl.streamCache.clear();
  const original = process.env.FREEPELIS_EXTERNAL;
  process.env.FREEPELIS_EXTERNAL = '0';
  try {
    assert.equal(fpl.externalEnabled(), false);
    const list = await fpl.getStreams(MOVIE_REF, { movie: true }, {
      fetchPage: async () => ({ body: PLAYER_MP4, url: MOVIE_REF }),
    });
    assert.deepEqual(list, [], 'sin HLS y sin enlace externo no hay streams');
  } finally {
    if (original === undefined) delete process.env.FREEPELIS_EXTERNAL;
    else process.env.FREEPELIS_EXTERNAL = original;
    fpl.streamCache.clear();
  }
});

test('pipeline: FreePelis está registrada como fuente con buscador', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'fpl');
  assert.ok(src, 'falta la fuente fpl');
  assert.equal(src.label, 'FreePelis');
  assert.equal(src.supportsMovies, true);
  assert.equal(typeof src.search, 'function');
  assert.equal(typeof src.resolve, 'function');
  assert.equal(src.skipSearch, undefined, 'sí participa en la búsqueda por título');
});

test('pipeline: el enlace externo pasa el filtro y no frena la búsqueda de HLS', async () => {
  pipeline.resultCache.clear();
  const external = {
    key: 'fake-ext', label: 'FakeExt', supportsMovies: true,
    search: async () => [{ title: 'Parasite', year: 2019, ref: 'x' }],
    resolve: async () => [{ kind: 'external', externalUrl: 'https://freepelis.com/pelicula/x/?vod=1080p' }],
  };
  const hls = {
    key: 'fake-hls', label: 'FakeHLS', supportsMovies: true,
    search: async () => [{ title: 'Parasite', year: 2019, ref: 'y' }],
    resolve: async () => [{ url: 'https://cdn.test/master.m3u8', quality: '720p' }],
  };
  const INFO = {
    imdbId: 'tt6751668', name: 'Parasite', names: ['Parasite'], aliases: [],
    year: 2019, tmdbId: '496243', type: 'movie', videos: [], source: 'cinemeta',
  };
  try {
    const out = await pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO, sources: [external, hls],
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams.length, 2);
    assert.equal(out.streams[0].url, 'https://cdn.test/master.m3u8', 'el HLS va primero');
    assert.equal(out.streams[1].kind, 'external', 'el externo va al final');
  } finally {
    pipeline.resultCache.clear();
  }
});

test('addon: toStream emite externalUrl + external:true para el enlace', () => {
  const st = toStream({
    kind: 'external',
    externalUrl: 'https://freepelis.com/serie/breaking-bad_U1396/temporada/1/capitulo/1/?vod=1080p',
    source: 'FreePelis', server: 'FreePelis', audio: 'Latino', quality: 'Auto',
    matchedSeason: 1, matchedEpisode: 1, matchTitle: 'Breaking Bad',
  });
  assert.equal(st.url, undefined);
  assert.equal(st.external, true);
  assert.match(st.externalUrl, /temporada\/1\/capitulo\/1/);
  assert.match(st.title, /Abrir en el navegador/);
  assert.equal(st.behaviorHints.proxyHeaders, undefined);
  assert.equal(st.behaviorHints.notWebReady, true);
});

test('addon: el embed de FacilitoPlay sigue sin marcarse como externo', () => {
  const st = toStream({
    kind: 'iframe', externalUrl: 'https://facilitoplay.com/e/pelicula/496243',
    source: 'FacilitoPlay', server: 'FacilitoPlay', audio: 'Latino', quality: 'Auto',
  });
  assert.equal(st.external, undefined);
  assert.match(st.title, /Reproductor embebido/);
});
