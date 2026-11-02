'use strict';

/**
 * Extractor compartido de HLS/MP4 (`lib/directMedia.js`).
 * Todo con HTML inyectado: sin red, sin ejecutar el JavaScript del sitio.
 */

process.env.VERIFY_HLS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('../lib/util');
const dm = require('../lib/directMedia');

const BASE = 'https://www.mundodonghua.com/ver/renegade-immortal/164';
const B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function toBase(n) {
  let s = '';
  let v = n;
  do { s = B62[v % 62] + s; v = Math.floor(v / 62); } while (v > 0);
  return s;
}

/** Empaqueta igual que el packer de Dean Edwards que usan los tres sitios. */
function pack(payload) {
  const words = [...new Set(payload.match(/[A-Za-z0-9_$]+/g) || [])]
    .filter((w) => !/^[0-9]+$/.test(w));
  const index = new Map(words.map((w, i) => [w, i]));
  const packed = payload.replace(/[A-Za-z0-9_$]+/g, (w) => (index.has(w) ? toBase(index.get(w)) : w));
  return `eval(function(p,a,c,k,e,d){e=function(c){return c};return p}('${packed}',62,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

test('util: isMediaUrl/mediaExt reconocen HLS y archivos directos', () => {
  assert.equal(util.isMediaUrl('https://cdn.test/hls/720p/master.m3u8?token=1'), true);
  assert.equal(util.isMediaUrl('https://cdn.test/v/720p/movie.mp4?token=1'), true);
  assert.equal(util.isMediaUrl('https://cdn.test/v/movie.mkv#t=10'), true);
  assert.equal(util.isMediaUrl('https://site.test/ver/1'), false);
  assert.equal(util.isMediaUrl('javascript:alert(1)'), false);
  assert.equal(util.mediaExt('https://cdn.test/v/movie.webm?x=1'), 'webm');
  assert.equal(util.mediaExt('https://cdn.test/hls/master.m3u8'), '');
});

test('directMedia: normalizeUrl decodifica entidades, escapes y resuelve relativas', () => {
  assert.equal(
    dm.normalizeUrl('https:\\/\\/cdn.test\\/hls\\/master.m3u8?a=1&amp;b=2', BASE),
    'https://cdn.test/hls/master.m3u8?a=1&b=2'
  );
  assert.equal(
    dm.normalizeUrl('"/hls/relativa.m3u8?token=abc"', BASE),
    'https://www.mundodonghua.com/hls/relativa.m3u8?token=abc'
  );
  assert.equal(dm.normalizeUrl('//cdn.test/v/video.mp4', BASE), 'https://cdn.test/v/video.mp4');
  assert.equal(dm.normalizeUrl('javascript:alert(1)', BASE), '');
  assert.equal(dm.normalizeUrl('https://www.fireload.com/x/12.mp4', BASE), '', 'descarga, no stream');
  assert.equal(dm.normalizeUrl('https://ads.example.com/banner.mp4', BASE), '', 'anuncio, no stream');
});

test('directMedia: collectMedia saca HLS y MP4 de HTML, JS y data-player-url', () => {
  const html = `
    <video controls><source src="https://cdn.example.com/720p/peli.mp4?token=a&amp;b=1"></video>
    <script>var player = { file: "https://cdn.example.com/hls/1080p/master.m3u8?token=x" };</script>
    <div data-player-url="https://videos.example.com/espejo/480p/peli.webm"></div>
    <a href="https://www.fireload.com/x/12.mp4">Descargar</a>
    <iframe src="https://ads.example.com/banner.mp4"></iframe>
  `;
  const hits = dm.collectMedia(dm.scanTexts(html), BASE);
  const urls = hits.map((h) => h.url);
  assert.ok(urls.includes('https://cdn.example.com/hls/1080p/master.m3u8?token=x'));
  assert.ok(urls.includes('https://cdn.example.com/720p/peli.mp4?token=a&b=1'));
  assert.ok(urls.includes('https://videos.example.com/espejo/480p/peli.webm'));
  assert.equal(urls.some((u) => /fireload|ads\.example/.test(u)), false);
  assert.equal(hits.find((h) => /master\.m3u8/.test(h.url)).quality, '1080p');
  assert.equal(hits.find((h) => h.ext === 'mp4').format, 'video');
  assert.equal(hits.find((h) => h.ext === 'm3u8').format, 'hls');
  // Solo MP4 si se pide: el HLS no se cuela.
  assert.deepEqual(
    dm.collectMedia(dm.scanTexts(html), BASE, { formats: ['video'] }).map((h) => h.ext).sort(),
    ['mp4', 'webm']
  );
});

test('directMedia: scanTexts desempaca packer y atob/Base64', () => {
  const packed = pack('$("#voe_tab").html(\'<iframe src="https://cdn.voe.test/hls/master.m3u8"></iframe>\');');
  const encoded = Buffer.from('var file="https://cdn.example.com/base64/720p/movie.mp4";').toString('base64');
  const html = `<script>${packed} atob("${encoded}");</script>`;
  const texts = dm.scanTexts(html);
  assert.ok(texts.some((t) => t.includes('cdn.voe.test/hls/master.m3u8')), 'desempaca el packer');
  assert.ok(texts.some((t) => t.includes('cdn.example.com/base64/720p/movie.mp4')), 'decodifica atob');
  const urls = dm.collectMedia(texts, BASE).map((h) => h.url);
  assert.ok(urls.includes('https://cdn.voe.test/hls/master.m3u8'));
  assert.ok(urls.includes('https://cdn.example.com/base64/720p/movie.mp4'));
});

test('directMedia: collectEmbedUrls encuentra iframes y data-player-url, no vídeos', () => {
  const html = `
    <iframe src="https://streamwish.to/e/abc123"></iframe>
    <div data-player-url="https://fastream.to/e/xyz"></div>
    <iframe data-src="https://cdn.example.com/direct/master.m3u8"></iframe>
    <iframe src="https://facebook.com/plugins/like.php"></iframe>
    <a href="https://gofile.io/d/abc">Descarga</a>
  `;
  const urls = dm.collectEmbedUrls(dm.scanTexts(html), BASE);
  assert.ok(urls.includes('https://streamwish.to/e/abc123'));
  assert.ok(urls.includes('https://fastream.to/e/xyz'));
  assert.equal(urls.some((u) => /master\.m3u8/.test(u)), false, 'un HLS no es un embed');
  assert.equal(urls.some((u) => /facebook|gofile/.test(u)), false);
});

test('directMedia: mediaResult marca HLS sin kind y MP4 como video', () => {
  const hls = dm.mediaResult({ url: 'https://cdn.test/hls/master.m3u8', quality: '1080p', ext: 'm3u8' }, {
    source: 'Prueba', audio: 'Latino', referer: BASE,
  });
  const mp4 = dm.mediaResult({ url: 'https://cdn.test/v/720p/movie.mp4', quality: '720p', ext: 'mp4' }, {
    source: 'Prueba', audio: 'Latino', referer: BASE,
  });
  assert.equal(hls.kind, undefined, 'HLS necesita proxyHeaders en el addon');
  assert.equal(hls.format, 'hls');
  assert.equal(mp4.kind, 'video', 'MP4 lo abre el player nativo');
  assert.equal(mp4.format, 'video');
  assert.equal(hls.source, 'Prueba');
  assert.equal(mp4.headers.Referer, BASE);
});

test('directMedia: extractFromHtml devuelve HLS + MP4 y diagnóstico sin red', async () => {
  const html = `
    <source src="https://cdn.example.com/720p/movie.mp4">
    <script>file="https://cdn.example.com/hls/master.m3u8";</script>
    <iframe src="https://streamwish.to/e/abc"></iframe>
  `;
  const list = await dm.extractFromHtml(html, {
    pageUrl: BASE,
    meta: { source: 'Prueba', audio: 'Sub Español', referer: BASE },
    resolveEmbeds: false,
  });
  assert.equal(list.length, 2);
  assert.equal(list.diag.hls, 1);
  assert.equal(list.diag.video, 1);
  assert.equal(list.diag.embeds, 1);
  assert.equal(list.diag.resolved, 0, 'resolveEmbeds:false no sale a la red');
});

test('directMedia: extracción profunda lee el MP4 escondido en el iframe', async () => {
  const html = '<iframe src="https://fastream.test/e/xyz"></iframe>';
  const seen = [];
  const fetchPage = async (url) => {
    seen.push(url);
    return {
      url,
      body: '<video><source src="https://cdn.example.com/oculto/720p/movie.mp4"></video>',
    };
  };
  const list = await dm.extractFromHtml(html, {
    pageUrl: BASE,
    meta: { source: 'Prueba', referer: BASE },
    resolveEmbeds: false,
    deep: true,
    fetchPage,
  });
  assert.ok(seen.includes('https://fastream.test/e/xyz'));
  assert.equal(list.diag.deepPages, 1);
  assert.equal(list.length, 1);
  assert.equal(list[0].url, 'https://cdn.example.com/oculto/720p/movie.mp4');
  assert.equal(list[0].kind, 'video');
});

test('directMedia: dedupeMedia conserva la mejor calidad por URL', () => {
  const out = dm.dedupeMedia([
    { url: 'https://cdn.test/hls/master.m3u8', quality: '480p' },
    { url: 'https://cdn.test/hls/master.m3u8', quality: '1080p' },
    { url: 'https://cdn.test/v/movie.mp4', quality: '720p' },
    { url: 'https://site.test/ver/1', quality: 'Auto' },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out.find((r) => r.format === 'hls').quality, '1080p');
  assert.equal(out.find((r) => r.format === 'video').kind, undefined, 'dedupe no inventa kind');
});

test('util: HLS camuflado y redacción de secretos', () => {
  assert.equal(util.isHlsLikeUrl('https://cdn.test/manifest?format=m3u8&token=1'), true);
  assert.equal(util.isHlsLikeUrl('https://cdn.test/play?type=hls'), true);
  assert.equal(util.isHlsLikeUrl('https://cdn.test/asset/manifest(format=m3u8-aapl)'), true);
  assert.equal(util.isHlsLikeUrl('https://site.test/ver/1'), false);
  assert.equal(util.isMediaUrl('https://cdn.test/manifest?format=m3u8'), true);
  assert.equal(
    util.redactSecrets('https://player.test/e?view_key=SECRETO&api_key=ABC&x=1 Bearer abcdefghijklmnop'),
    'https://player.test/e?view_key=[REDACTADO]&api_key=[REDACTADO]&x=1 Bearer [REDACTADO]'
  );
});

test('directMedia: capas %XX, invertidas, concatenadas, HLS por query y Azure', () => {
  const target = 'https://cdn.test/hls/master.m3u8?token=abc';
  const fixtures = [
    ['percent', '<script>var u="https%3A%2F%2Fcdn.test%2Fhls%2Fmaster.m3u8%3Ftoken%3Dabc";</script>'],
    ['reverse', `<script>var r="${[...target].reverse().join('')}";</script>`],
    ['concat', '<script>var c="https://cdn.test/hls/" + "master.m3u8" + "?token=abc";</script>'],
    ['hls-query', '<script>var q="https://cdn.test/manifest?format=m3u8&token=1";</script>'],
    ['azure', '<script>var a="https://cdn.test/asset/manifest(format=m3u8-aapl)";</script>'],
  ];
  const expected = [
    target,
    target,
    'https://cdn.test/hls/master.m3u8?token=abc',
    'https://cdn.test/manifest?format=m3u8&token=1',
    'https://cdn.test/asset/manifest(format=m3u8-aapl)',
  ];
  fixtures.forEach(([name, html], i) => {
    const urls = dm.collectMedia(dm.scanTexts(html), BASE).map((h) => h.url);
    assert.ok(urls.includes(expected[i]), `${name}: ${JSON.stringify(urls)}`);
  });
  const hlsQuery = dm.collectMedia(dm.scanTexts(fixtures[3][1]), BASE)[0];
  assert.equal(hlsQuery.format, 'hls', '?format=m3u8 se etiqueta como HLS');
  assert.equal(hlsQuery.ext, 'm3u8');
});

test('directMedia: findConfigUrls sigue iframes y API, no estáticos ni vídeos', () => {
  const html = `
    <iframe src="https://upstream.test/e/abc"></iframe>
    <script>fetch("/api/v1/source?id=1"); location.href = "/player/next";</script>
    <link rel="stylesheet" href="/css/app.css">
    <img src="/img/logo.png">
    <source src="https://cdn.test/hls/master.m3u8">
  `;
  const urls = dm.findConfigUrls(html, 'https://player.test/e/1', { max: 8 });
  assert.ok(urls.includes('https://player.test/api/v1/source?id=1'));
  assert.ok(urls.includes('https://upstream.test/e/abc'));
  assert.ok(urls.includes('https://player.test/player/next'));
  assert.equal(urls.some((u) => /app\.css|logo\.png|master\.m3u8/.test(u)), false);
});

test('directMedia: normalizeUrl conserva el paréntesis de Azure y descarta fragmentos sueltos', () => {
  assert.equal(
    dm.normalizeUrl('https://cdn.test/asset/manifest(format=m3u8-aapl)', BASE),
    'https://cdn.test/asset/manifest(format=m3u8-aapl)'
  );
  assert.deepEqual(dm.collectMedia(dm.scanTexts('<script>var x="master.m3u8";</script>'), BASE), []);
});
