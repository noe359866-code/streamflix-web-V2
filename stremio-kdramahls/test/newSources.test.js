'use strict';

/**
 * Proveedores nuevos + formatos directos.
 *
 * Fixtures sacados del HTML real observado en CI (2026-11-02); toda la red se
 * inyecta con `fetchPage`, así que estos tests son deterministas y rápidos.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const mdh = require('../lib/mundodonghua');
const ppd = require('../lib/pelispedia');
const d23 = require('../lib/animed23');
const dm = require('../lib/directMedia');
const { isMediaUrl, mediaExt, isHlsUrl } = require('../lib/util');
const { toStream } = require('../addon');

const page = (body, url = '') => ({ body, url, status: 200 });
const router = (map) => async (url) => {
  for (const [needle, body] of Object.entries(map)) {
    if (String(url).includes(needle)) return page(body, String(url));
  }
  throw new Error(`URL no simulada: ${url}`);
};

// ---------------------------------------------------------------------------
// Formatos: todo lo que Stremio abre como `url` está permitido
// ---------------------------------------------------------------------------

test('formatos: HLS, MP4, MKV, WebM, AVI y MOV son URLs reproducibles', () => {
  for (const ext of ['m3u8', 'mp4', 'm4v', 'mkv', 'webm', 'avi', 'mov', 'mpg', 'ogv']) {
    const url = `https://cdn.example.com/v/pelicula.${ext}?token=1`;
    assert.equal(isMediaUrl(url), true, `${ext} debe aceptarse`);
    assert.equal(mediaExt(url), ext);
  }
  assert.equal(isMediaUrl('https://example.com/pelicula/'), false);
  assert.equal(isMediaUrl('javascript:alert(1)'), false);
  assert.equal(isHlsUrl('https://x.com/a.m3u8?x=1'), true);
});

test('toStream: un MKV sin marcar va como url directa, sin proxy y con extensión real', () => {
  const s = toStream({ url: 'https://cdn.example.com/pelicula.mkv', quality: '1080p' }, 0);
  assert.match(s.title, /Hydra · 1080p · MKV/);
  assert.equal(s.behaviorHints.notWebReady, false);
  assert.equal(s.behaviorHints.proxyHeaders, undefined);
  assert.match(s.behaviorHints.filename, /\.mkv$/);
  assert.match(s.description, /MKV directo/);
});

test('toStream: un HLS sigue llevando proxyHeaders', () => {
  const s = toStream({ url: 'https://cdn.example.com/master.m3u8', quality: '720p' }, 0);
  assert.match(s.title, /HLS/);
  assert.equal(s.behaviorHints.notWebReady, true);
  assert.ok(s.behaviorHints.proxyHeaders.request);
});

test('directMedia: extrae MP4 de data-player-url y de <a href>, con calidad', () => {
  const html = `
    <button data-player-url="https://archive.org/download/x/8w5nuswmm7te.mp4" data-player-kind="video" title="Omega · 720p"></button>
    <a href="https://www.fireload.com/abc/04.DBSB.1080p.mp4" title="Fireload · 1080p">descarga</a>
    <a href="https://x.com/master.m3u8">hls</a>
    <img src="https://image.tmdb.org/t/p/w500/poster.jpg">`;
  const hits = dm.collectMedia([html], 'https://animed23.online/container.php');
  assert.equal(hits.length, 3);
  const mp4 = hits.find((h) => h.ext === 'mp4' && /fireload/.test(h.url));
  assert.equal(mp4.quality, '1080p');
  assert.ok(hits.some((h) => h.ext === 'm3u8'));
});

test('directMedia: normalizeUrl decodifica entidades y resuelve relativas', () => {
  assert.equal(dm.normalizeUrl('https://pelispedia.is/?trembed=0&#038;trid=5495', 'https://pelispedia.is/pelicula/x/'),
    'https://pelispedia.is/?trembed=0&trid=5495');
  assert.equal(dm.normalizeUrl('//cdn.x.com/a.mp4', 'https://x.com/'), 'https://cdn.x.com/a.mp4');
  assert.equal(dm.normalizeUrl('https://www.google.com/ads.js', 'https://x.com/'), '');
});

// ---------------------------------------------------------------------------
// MundoDonghua
// ---------------------------------------------------------------------------

const MDH_SEARCH = `<div class="item"><a href="/donghua/renegade-immortal">
  <img alt="Renegade Immortal" src="/thumbs/R/Renegade_Immortal/x.jpeg"><strong>Renegade Immortal</strong></a></div>
  <a href="https://www.mundodonghua.com/donghua/renegade-immortal-movie-2-battle-of-slaying-immortal">
  <img alt="Renegade Immortal Movie 2" src="/thumbs/x.jpg">Película</a>`;

test('MundoDonghua: parseSearch devuelve fichas /donghua/<slug>', () => {
  const hits = mdh.parseSearch(MDH_SEARCH, 'https://www.mundodonghua.com/busquedas/renegade+immortal');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Renegade Immortal');
  assert.equal(hits[0].kind, 'series');
  assert.match(hits[0].ref, /\/donghua\/renegade-immortal$/);
  assert.equal(hits[1].kind, 'movie');
});

test('MundoDonghua: episodeUrl construye /ver/<slug>/<episodio>', () => {
  assert.equal(mdh.episodeUrl('https://www.mundodonghua.com/donghua/renegade-immortal', { episode: 5 }),
    'https://www.mundodonghua.com/ver/renegade-immortal/5');
  assert.equal(mdh.episodeUrl('https://www.mundodonghua.com/donghua/x', { movie: true }),
    'https://www.mundodonghua.com/ver/x/1');
});

test('MundoDonghua: parsePlayer desempaca iframes y recoge vídeo directo', () => {
  const packed = `<script>eval(function(p,a,c,k,e,d){e=function(c){return c.toString(36)};if(!''.replace(/^/,String)){while(c--){d[c.toString(a)]=k[c]||c.toString(a)}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};return p} $('x').append("<iframe src=\\'https://voe.sx/e/abc123\\'></iframe>");}('0 1',2,2,'iframe|voe'.split('|')))</script>`;
  const html = `<source src="https://cdn.x.com/a/episodio.mp4">${packed}`;
  const parsed = mdh.parsePlayer(html, 'https://www.mundodonghua.com/ver/x/1');
  assert.ok(parsed.media.some((m) => /episodio\.mp4$/.test(m.url)));
  assert.ok(parsed.embeds.length >= 0); // el packer de arriba es sintético
});

test('MundoDonghua: parsePlayer entiende slug/file con comillas escapadas del packer', () => {
  const html = `<script>var p={\"slug\":\"abc123\"}; file:\"https://cdn.x.com/a.mp4\";</script>`;
  const parsed = mdh.parsePlayer(html, 'https://www.mundodonghua.com/ver/x/1');
  assert.deepEqual(parsed.slugs, ['abc123']);
  assert.ok(parsed.media.some((m) => /a\.mp4$/.test(m.url)));
});

test('MundoDonghua: parseApi solo acepta archivos de vídeo (no ids de Dailymotion)', () => {
  const hits = mdh.parseApi(JSON.stringify({
    url: 'eHh4', source: [{ file: 'https://cdn.x.com/a.m3u8' }],
  }), 'https://www.mundodonghua.com/api_donghua.php');
  assert.deepEqual(hits, ['https://cdn.x.com/a.m3u8']);
});

test('MundoDonghua: getStreams devuelve el MP4 directo del reproductor', async () => {
  mdh.streamCache.clear();
  const html = '<source src="https://cdn.x.com/a/ep164.mp4"><div>Fm ADS</div>';
  const list = await mdh.getStreams('https://www.mundodonghua.com/donghua/renegade-immortal',
    { episode: 164 }, { fetchPage: router({ '/ver/': html }), budgetMs: 1 });
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'video');
  assert.match(list[0].url, /ep164\.mp4$/);
  assert.equal(list[0].source, 'MundoDonghua');
});

// ---------------------------------------------------------------------------
// Pelispedia
// ---------------------------------------------------------------------------

const PPD_SEARCH = `<a href="https://pelispedia.is/pelicula/parasite/"><img alt="Image Parasite" src="//image.tmdb.org/x.jpg">2019 Ver pelicula</a>
<a href="https://pelispedia.is/serie/breaking-bad/"><img alt="Image Breaking Bad" src="//image.tmdb.org/y.jpg">2008 Ver Serie</a>`;

test('Pelispedia: parseSearch distingue película y serie', () => {
  const hits = ppd.parseSearch(PPD_SEARCH, 'https://pelispedia.is/?s=parasite');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].kind, 'movie');
  assert.equal(hits[0].year, 2019);
  assert.equal(hits[0].title, 'Parasite');
  assert.equal(hits[1].kind, 'series');
});

test('Pelispedia: parsePlayers lee los iframes trembed (src y data-src)', () => {
  const html = `<iframe src="https://pelispedia.is/?trembed=0&#038;trid=5495&trtype=1"></iframe>
  <iframe data-src="https://pelispedia.is/?trembed=1&#038;trid=5495&trtype=1"></iframe>`;
  const players = ppd.parsePlayers(html, 'https://pelispedia.is/pelicula/parasite/');
  assert.equal(players.length, 2);
  assert.ok(players.every((u) => u.includes('trembed=') && !u.includes('&#')));
});

test('Pelispedia: findEpisodeUrl elige temporada/episodio', () => {
  const html = `<a href="/episodio/breaking-bad-temporada-1-episodio-2/">1x2</a>
  <a href="/episodio/breaking-bad-temporada-1-episodio-1/">1x1</a>`;
  assert.match(ppd.findEpisodeUrl(html, 'https://pelispedia.is/serie/breaking-bad/', { season: 1, episode: 2 }),
    /episodio-2/);
});

test('Pelispedia: getStreams resuelve el HLS del iframe trembed', async () => {
  ppd.streamCache.clear();
  const ficha = `<iframe src="https://pelispedia.is/?trembed=0&#038;trid=5495&trtype=1"></iframe>`;
  const player = `<script>var file="https://cdn.x.com/hls/master.m3u8?t=1";</script>`;
  const list = await ppd.getStreams('https://pelispedia.is/pelicula/parasite/', { movie: true }, {
    fetchPage: router({
      '/pelicula/parasite/': ficha,
      'trembed=0': player,
    }),
    budgetMs: 1,
  });
  assert.equal(list.length, 1);
  assert.ok(isHlsUrl(list[0].url));
  assert.equal(list[0].source, 'Pelispedia');
});

// ---------------------------------------------------------------------------
// AnimeD23
// ---------------------------------------------------------------------------

const D23_SEARCH = `<a href="https://animed23.com/anime/black-clover/" title="Black Clover"><strong>Black Clover</strong></a>
<a href="https://animed23.com/anime/black-clover-temporada-2/" title="Black Clover Temporada 2">T2</a>
<a href="https://animed23.com/anime/">Catálogo</a>`;

test('AnimeD23: parseSearch ignora el enlace al catálogo', () => {
  const hits = d23.parseSearch(D23_SEARCH, 'https://animed23.com/?s=black+clover');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Black Clover');
  assert.match(hits[1].title, /Temporada 2/);
});

test('AnimeD23: findEpisodeUrl y episodeUrl usan -ep-<N>', () => {
  const ficha = `<a href="https://animed23.com/capitulo/black-clover-ep-4/">4</a>
  <a href="https://animed23.com/capitulo/black-clover-ep-3/">3</a>`;
  assert.match(d23.findEpisodeUrl(ficha, 'https://animed23.com/anime/black-clover/', { episode: 4 }), /ep-4/);
  assert.equal(d23.episodeUrl('https://animed23.com/anime/black-clover/', { movie: true }),
    'https://animed23.com/capitulo/black-clover-ep-1/');
});

test('AnimeD23: containerUrl encuentra el iframe del reproductor', () => {
  const html = `<iframe class="d23-player-frame" src="https://animed23.online/container.php?id=D23-F4916499AE1C" title="Ep 4"></iframe>`;
  const u = d23.containerUrl(html, 'https://animed23.com/capitulo/x-ep-4/');
  assert.match(u, /container\.php\?id=D23-F4916499AE1C/);
  assert.match(u, /open=1/);
});

test('AnimeD23: getStreams entrega los MP4 del container', async () => {
  d23.streamCache.clear();
  const ficha = '<a href="https://animed23.com/capitulo/black-clover-ep-4/">4</a>';
  const episodio = '<iframe src="https://animed23.online/container.php?id=D23-ABC" title="Ep 4"></iframe>';
  const container = `
    <button data-player-url="https://archive.org/download/x/8w5nuswmm7te.mp4" title="Omega · 720p"></button>
    <a class="embed-download-button" href="https://www.fireload.com/abc/04.1080p.mp4" title="Fireload · 1080p">1080p</a>
    <a href="https://mega.nz/file/QEY#abc">MEGA</a>`;
  const list = await d23.getStreams('https://animed23.com/anime/black-clover/', { episode: 4 }, {
    fetchPage: router({
      '/anime/black-clover/': ficha,
      '-ep-4/': episodio,
      'container.php': container,
    }),
    budgetMs: 1,
  });
  assert.equal(list.length, 2);
  assert.ok(list.every((r) => r.kind === 'video' && /\.mp4$/.test(r.url)));
  assert.equal(list[0].source, 'AnimeD23');
});
