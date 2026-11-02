'use strict';

/**
 * Fachada URL -> HLS/MP4 para Mundo Donghua, PelisPedia y AnimeD23.
 * Los tests inyectan `fetchPage`: no salen a la red.
 */

process.env.VERIFY_HLS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const extractor = require('../lib/extractor');
const mdh = require('../lib/mundodonghua');
const { publicExtract } = require('../server');
const extractorPage = require('../lib/extractorPage');

const MEDIA = `<html><body>
<video><source src="https://cdn.example.com/720p/video.mp4?token=abc"></video>
<script>var player={file:"https://cdn.example.com/hls/1080p/master.m3u8?token=xyz"};</script>
</body></html>`;
const MDH_DETAIL = '<ul><li class="md-episode-item" data-ep="1"><a href="/ver/renegade-immortal/1">EP1</a></li></ul>';
const AD23_DETAIL = '<a href="https://animed23.com/capitulo/black-clover-ep-1/">EP 1</a>';

function fakeFetch(extra = {}) {
  return async (url) => {
    if (url.includes('/donghua/')) return { body: MDH_DETAIL, url };
    if (/\/anime\/[^/]+\/?$/.test(url) && !url.includes('/capitulo/')) return { body: AD23_DETAIL, url };
    if (typeof extra === 'function') return extra(url);
    return { body: extra[url] || MEDIA, url };
  };
}

function names(text) {
  const t = String(text || '').toLowerCase();
  return ['mundodonghua', 'pelispedia', 'animed23', 'mundo donghua']
    .filter((n) => t.includes(n));
}

test('extractor: reconoce fichas, capítulos y contenedores de las 3 fuentes', () => {
  assert.equal(extractor.detectProvider('https://www.mundodonghua.com/donghua/renegade-immortal').key, 'mdh');
  const ep = extractor.detectProvider('https://www.mundodonghua.com/ver/renegade-immortal/164');
  assert.equal(ep.key, 'mdh');
  assert.equal(ep.ref, 'renegade-immortal');
  assert.deepEqual(ep.want, { movie: false, season: 1, episode: 164 });

  const movie = extractor.detectProvider('https://pelispedia.is/pelicula/matrix/');
  assert.equal(movie.key, 'ppd');
  assert.equal(movie.want.movie, true);
  const chapter = extractor.detectProvider('https://pelispedia.is/capitulo/ben-10-temporada-2-capitulo-7/');
  assert.equal(chapter.ref, 'https://pelispedia.is/serie/ben-10/');
  assert.equal(chapter.want.season, 2);
  assert.equal(chapter.want.episode, 7);

  const anime = extractor.detectProvider('https://animed23.com/capitulo/black-clover-ep-12/');
  assert.equal(anime.key, 'ad23');
  assert.equal(anime.want.episode, 12);
  const container = extractor.detectProvider('https://animed23.online/container.php?id=D23-1&open=1&lang=LAT');
  assert.equal(container.key, 'ad23');
  assert.deepEqual(container.container, { id: 'D23-1', lang: 'LAT' });
  assert.equal(container.want.audio, 'Latino');
  assert.equal(extractor.detectProvider('https://streamwish.to/e/abc').key, 'embed');
});

test('extractor: un .m3u8/.mp4 directo se devuelve sin descargar nada', async () => {
  const r = await extractor.extractFromUrl('https://cdn.example.com/720p/movie.mp4?token=1', {
    fetchPage: async () => { throw new Error('no debe haber red'); },
  });
  assert.equal(r.ok, true);
  assert.equal(r.mp4.length, 1);
  assert.equal(r.streams[0].url, 'https://cdn.example.com/720p/movie.mp4?token=1');
  assert.equal(r.diag.pages, 0);
});

test('extractor: Mundo Donghua extrae HLS y MP4 de un capítulo', async () => {
  mdh.streamCache.clear();
  mdh.metaCache.clear();
  const r = await extractor.extractFromUrl('https://www.mundodonghua.com/ver/renegade-immortal/1', {
    fetchPage: fakeFetch(), deep: false, resolveEmbeds: false,
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.hls.length, 1);
  assert.equal(r.mp4.length, 1);
  assert.equal(r.provider.key, 'mdh');
  assert.ok(r.diag.pages >= 2, 'abre ficha + capítulo');
});

test('extractor: PelisPedia extrae HLS y MP4 de una película', async () => {
  const r = await extractor.extractFromUrl('https://pelispedia.is/pelicula/matrix/', {
    fetchPage: fakeFetch(), deep: false, resolveEmbeds: false,
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.provider.key, 'ppd');
  assert.equal(r.requested.movie, true);
  assert.equal(r.hls.length, 1);
  assert.equal(r.mp4.length, 1);
});

test('extractor: AnimeD23 extrae HLS y MP4 de una ficha de anime', async () => {
  const r = await extractor.extractFromUrl('https://animed23.com/anime/black-clover/?episode=1', {
    fetchPage: fakeFetch(), deep: false, resolveEmbeds: false,
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.provider.key, 'ad23');
  assert.equal(r.requested.episode, 1);
  assert.equal(r.hls.length, 1);
  assert.equal(r.mp4.length, 1);
});

test('extractor: el contenedor del reproductor también es extraíble', async () => {
  const r = await extractor.extractFromUrl('https://animed23.online/container.php?id=D23-1&open=1&lang=SUB', {
    fetchPage: fakeFetch(), deep: false, resolveEmbeds: false,
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.hls.length, 1);
  assert.equal(r.mp4.length, 1);
  assert.equal(r.diag.pages, 1);
});

test('extractor: --format hls / mp4 filtra la lista sin perder los conteos', async () => {
  const url = 'https://pelispedia.is/pelicula/matrix/';
  const hls = await extractor.extractFromUrl(url, { fetchPage: fakeFetch(), deep: false, resolveEmbeds: false, format: 'hls' });
  assert.equal(hls.streams.length, 1);
  assert.equal(hls.streams[0].format, 'hls');
  assert.equal(hls.mp4.length, 1, 'el conteo de MP4 sigue disponible');

  const mp4 = await extractor.extractFromUrl(url, { fetchPage: fakeFetch(), deep: false, resolveEmbeds: false, format: 'mp4' });
  assert.equal(mp4.streams.length, 1);
  assert.equal(mp4.streams[0].format, 'video');
  assert.equal(mp4.hls.length, 1);
});

test('extractor: búsqueda por título en una fuente concreta', async () => {
  const original = mdh.searchShows;
  mdh.searchShows = async () => [{ title: 'Renegade Immortal', ref: 'renegade-immortal', kind: 'series' }];
  mdh.streamCache.clear();
  mdh.metaCache.clear();
  try {
    const r = await extractor.extractFromQuery('mdh', 'renegade immortal', {
      fetchPage: fakeFetch(), deep: false, resolveEmbeds: false, episode: 1,
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.provider.key, 'mdh');
    assert.ok(r.hls.length || r.mp4.length);
  } finally {
    mdh.searchShows = original;
  }
});

test('extractor: rechaza hosts privados (anti-SSRF)', async () => {
  for (const url of [
    'http://127.0.0.1/x.mp4',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost/ver/1',
    'ftp://cdn.example.com/v.mp4',
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const r = await extractor.extractFromUrl(url, {
      fetchPage: async () => { throw new Error('no debe haber red'); },
    });
    assert.equal(r.ok, false, url);
    assert.match(r.error, /URL no permitida/);
  }
  assert.equal(extractor.isSafeUrl('https://cdn.example.com/v/master.m3u8'), true);
});

test('extractor: /extract oculta fuentes, cabeceras y diagnóstico interno', async () => {
  const result = await extractor.extractFromUrl('https://www.mundodonghua.com/ver/renegade-immortal/1', {
    fetchPage: fakeFetch(), deep: false, resolveEmbeds: false,
  });
  const hidden = publicExtract(result, false);
  assert.equal(hidden.ok, true);
  assert.deepEqual(names(JSON.stringify(hidden)), [], 'sin nombres de proveedores');
  assert.equal(hidden.provider, undefined);
  assert.equal(hidden.streams[0].headers, undefined, 'sin Referer de la web de origen');
  assert.equal(hidden.streams[0].source, undefined);
  assert.equal(hidden.diag.provider, undefined);
  assert.ok(hidden.streams[0].url.includes('cdn.example.com'), 'la URL del vídeo sí se conserva');

  const shown = publicExtract(result, true);
  assert.equal(shown.provider.key, 'mdh');
  assert.ok(shown.diag.provider, 'reveal=1 muestra el diagnóstico del proveedor');
});

test('extractor: /extract limpia también los errores que nombran dominios', () => {
  const fake = {
    ok: false,
    error: 'Red https://pelispedia.is/?s=matrix: fetch failed · MundoDonghua caído',
    provider: { key: 'ppd', label: 'PelisPedia', base: 'https://pelispedia.is' },
    input: 'https://pelispedia.is/pelicula/matrix/',
    requested: { movie: true, season: 1, episode: 1, format: 'all', deep: true },
    hls: [], mp4: [], streams: [],
    diag: { pages: 0, hls: 0, mp4: 0, ms: 1, reason: 'Animed23 sin respuesta' },
  };
  const hidden = publicExtract(fake, false);
  assert.deepEqual(names(JSON.stringify(hidden)), []);
  assert.equal(hidden.provider, undefined);
  assert.equal(hidden.input, undefined);
  assert.match(hidden.error, /una fuente/);
});

test('extractor: la página /extractor es neutral y tiene el formulario', () => {
  const html = extractorPage.page({ version: '3.10.0', base: 'https://hydra.test' });
  assert.match(html, /id="url"/);
  assert.match(html, /\/extract\?/);
  assert.match(html, /HLS \/ MP4/);
  assert.deepEqual(names(html), []);
});
