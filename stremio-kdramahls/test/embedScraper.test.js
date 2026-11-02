'use strict';

/**
 * Scraper HLS de los reproductores embebidos «nuevos» (Vimeus, TukiPlay,
 * VideoAPI y TONPlayer) + integración con `/extract` y el pipeline de Stremio.
 *
 * Todo con `fetchPage` inyectado: no sale a la red ni ejecuta el JS de los
 * players. FacilitoPlay se queda FUERA por su documentación (sin enlaces
 * directos, sin robots/precarga).
 */

process.env.VERIFY_HLS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');

const es = require('../lib/embedScraper');
const vimeus = require('../lib/vimeus');
const tukiplay = require('../lib/tukiplay');
const videoapi = require('../lib/videoapi');
const tonplayer = require('../lib/tonplayer');
const extractor = require('../lib/extractor');
const { publicExtract } = require('../server');
const pipeline = require('../lib/pipeline');

const VIM_URL = 'https://vimeus.com/e/movie?tmdb=550&view_key=SECRETO';
const TUK_URL = 'https://tukiplay.com/embed/movie/550';
const VAP_URL = 'https://videoapi.la/e/movie/550';
const TON_URL = 'https://player.tonplayer.space/play/movie/550';
const FPY_URL = 'https://facilitoplay.com/e/pelicula/550';

async function withEnv(values, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(values)) {
    saved.set(k, process.env[k]);
    if (v == null) delete process.env[k];
    else process.env[k] = String(v);
  }
  try { return await fn(); } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const EMBED_HTML = `
  <iframe src="https://upstream.test/e/abc"></iframe>
  <script>fetch("/api/v1/source?id=1")</script>
`;
const HLS_HTML = `
  <script>var player = { file: "https://cdn.test/hls/1080p/master.m3u8?token=xyz" };</script>
  <video><source src="https://cdn.test/720p/movie.mp4"></video>
`;

function deepFetchPage() {
  const calls = [];
  const fetchPage = async (u, o = {}) => {
    calls.push({ url: u, opts: o });
    if (u.includes('vimeus.com/e/movie') || u.includes('tukiplay.com/embed')) return { url: u, body: EMBED_HTML };
    if (u.includes('upstream.test')) return { url: u, body: HLS_HTML };
    return { url: u, body: '<p>sin vídeo</p>' };
  };
  return { calls, fetchPage };
}

test('embedScraper: detecta los 5 proveedores y normaliza alias/generadores', () => {
  assert.equal(es.detect(VIM_URL).key, 'vim');
  assert.equal(es.detect(TUK_URL).key, 'tuk');
  assert.equal(es.detect(VAP_URL).key, 'vap');
  assert.equal(es.detect(TON_URL).key, 'ton');
  assert.equal(es.detect(FPY_URL).noScrape, true);
  assert.equal(es.detect('https://otro.test/e/1'), null);

  const vim = es.detect(VIM_URL);
  assert.equal(
    es.normalizeInput(VIM_URL, vim).url,
    vimeus.embedUrl({ tmdbId: '550', movie: true, viewKey: 'SECRETO' })
  );
  assert.equal(
    es.normalizeInput('https://videoapi.la/api/v1/public/embed?type=movie&tmdb=550', es.detect(VAP_URL)).url,
    'https://videoapi.la/e/movie/550'
  );
  assert.equal(
    es.normalizeInput('https://videoapi.la/api/v1/public/embed?type=tv&tmdb=1399&season=2&episode=3', es.detect(VAP_URL)).url,
    'https://videoapi.la/e/tv/1399/2/3'
  );
  assert.equal(
    es.normalizeInput('https://tukiplay.com/movie/550', es.detect(TUK_URL)).url,
    'https://tukiplay.com/embed/movie/550'
  );
  assert.equal(es.normalizeInput(TON_URL, es.detect(TON_URL)).url, TON_URL);
});

test('embedScraper: cabeceras de iframe/API y de reproducción del CDN real', () => {
  const vim = es.detect(VIM_URL);
  const iframe = es.headersFor(vim, VIM_URL, vim.referer);
  assert.equal(iframe['Sec-Fetch-Dest'], 'iframe');
  assert.equal(iframe['Sec-Fetch-Mode'], 'navigate');
  assert.equal(iframe['Sec-Fetch-Site'], 'cross-site');
  assert.equal(iframe.Referer, vim.referer);
  assert.equal(iframe.Origin, 'https://vimeus.com');

  const api = es.headersFor(vim, 'https://vimeus.com/api/v1/source?id=1', VIM_URL);
  assert.equal(api['Sec-Fetch-Dest'], 'empty');
  assert.equal(api['X-Requested-With'], 'XMLHttpRequest');
  assert.match(api.Accept, /application\/json/);

  const play = es.playbackHeaders('https://cdn.test/hls/master.m3u8', vim);
  assert.equal(play.Referer, 'https://cdn.test/');
  assert.equal(play.Origin, 'https://cdn.test');
  assert.match(play['User-Agent'], /Mozilla/);
});

test('embedScraper: deep scan del iframe + API devuelve HLS y MP4 con Referer del CDN', async () => {
  const { calls, fetchPage } = deepFetchPage();
  const res = await es.scrape(VIM_URL, { fetchPage, deepBudget: 6, timeoutMs: 2000 });
  assert.equal(res.ok, true);
  assert.equal(res.provider.key, 'vim');
  assert.equal(res.diag.hls, 1);
  assert.equal(res.diag.mp4, 1);
  assert.equal(res.diag.config, 2);
  assert.equal(res.diag.pages, 3);
  assert.ok(res.diag.visited.some((u) => u.includes('/api/v1/source')));
  assert.ok(res.diag.visited.some((u) => u.includes('upstream.test/e/abc')));
  assert.match(res.diag.visited[0], /view_key=\[REDACTADO\]/);
  assert.doesNotMatch(JSON.stringify(res.diag), /SECRETO/);

  const hls = res.streams.find((s) => s.format === 'hls');
  assert.equal(hls.url, 'https://cdn.test/hls/1080p/master.m3u8?token=xyz');
  assert.equal(hls.quality, '1080p');
  assert.equal(hls.source, 'Vimeus');
  assert.equal(hls.headers.Referer, 'https://upstream.test/', 'el HLS apareció en el CDN de terceros');
  assert.equal(hls.headers.Origin, 'https://upstream.test');

  assert.ok(calls.some((c) => c.opts.headers['Sec-Fetch-Dest'] === 'iframe'));
  assert.ok(calls.some((c) => c.url.includes('/api/v1/source') && c.opts.headers['Sec-Fetch-Dest'] === 'empty'));
});

test('embedScraper: si no hay HLS/MP4 devuelve diagnóstico y deja el iframe como plan B', async () => {
  const fetchPage = async (u) => {
    if (u.includes('tukiplay.com/embed')) return { url: u, body: '<script>fetch("/api/source?id=1")</script>' };
    return { url: u, body: '<p>Este video no está disponible</p>' };
  };
  const res = await es.scrape(TUK_URL, { fetchPage, deepBudget: 4, timeoutMs: 2000 });
  assert.equal(res.ok, false);
  assert.deepEqual(res.streams, []);
  assert.match(res.diag.reason, /sin HLS\/MP4/);
  assert.ok(res.diag.config >= 1);
  assert.ok(res.diag.pages >= 2);
  assert.ok(res.diag.visited.some((u) => u.includes('/api/source')));
});

test('embedScraper: FacilitoPlay NO hace red (docs: sin enlaces directos ni robots)', async () => {
  let calls = 0;
  const res = await es.scrape(FPY_URL, {
    fetchPage: async () => { calls += 1; return { body: HLS_HTML }; },
  });
  assert.equal(calls, 0);
  assert.equal(res.ok, false);
  assert.equal(res.provider.key, 'fpy');
  assert.match(res.diag.reason, /FacilitoPlay/);
  assert.equal(res.diag.pages, 0);
});

test('embedScraper: anti-SSRF bloquea orígenes privados aunque se configuren', async () => {
  await withEnv({ VIMEUS_ORIGIN: 'http://127.0.0.1:7000', VIMEUS_REFERER: null }, async () => {
    let calls = 0;
    const res = await es.scrape('http://127.0.0.1:7000/e/movie?tmdb=550', {
      fetchPage: async () => { calls += 1; return { body: HLS_HTML }; },
    });
    assert.equal(res.ok, false);
    assert.match(res.diag.reason, /anti-SSRF/);
    assert.equal(calls, 0);
  });
});

test('embedScraper: orígenes configurables y flag HYDRA_SCRAPE_EMBEDS', async () => {
  await withEnv({
    VIMEUS_ORIGIN: 'https://vimeus.mirror.test',
    VIMEUS_REFERER: null,
    TUKIPLAY_BASE: 'https://tuki.mirror.test',
    VIDEOAPI_BASE: 'https://videoapi.mirror.test',
    TONPLAYER_BASE: 'https://ton.mirror.test',
    HYDRA_SCRAPE_EMBEDS: '1',
  }, () => {
    assert.equal(es.scraperEnabled(), true);
    assert.equal(pipeline.scraperEnabled(), true);
    assert.equal(es.detect('https://vimeus.mirror.test/e/movie?tmdb=550').origin, 'https://vimeus.mirror.test');
    assert.equal(es.detect('https://tuki.mirror.test/embed/movie/550').origin, 'https://tuki.mirror.test');
    assert.equal(es.detect('https://videoapi.mirror.test/e/movie/550').origin, 'https://videoapi.mirror.test');
    assert.equal(es.detect('https://ton.mirror.test/play/movie/550').origin, 'https://ton.mirror.test');
    assert.match(vimeus.embedUrl({ tmdbId: '550', movie: true }), /^https:\/\/vimeus\.mirror\.test\//);
    assert.match(tukiplay.embedUrl({ tmdbId: '550', movie: true }), /^https:\/\/tuki\.mirror\.test\//);
    assert.match(videoapi.embedUrl({ tmdbId: '550', movie: true }), /^https:\/\/videoapi\.mirror\.test\//);
    assert.match(tonplayer.embedUrl({ tmdbId: '550', movie: true }), /^https:\/\/ton\.mirror\.test\//);
  });
  await withEnv({ HYDRA_SCRAPE_EMBEDS: null }, () => {
    assert.equal(es.scraperEnabled(), true, 'v3.10.0: activo por defecto');
    assert.equal(pipeline.scraperEnabled(), true);
  });
  await withEnv({ HYDRA_SCRAPE_EMBEDS: '0' }, () => {
    assert.equal(es.scraperEnabled(), false, 'solo se apaga con 0/false/no/off');
    assert.equal(pipeline.scraperEnabled(), false);
  });
});

test('extractor + /extract: una URL de Vimeus pasa por el scraper y sigue siendo neutra', async () => {
  const { fetchPage } = deepFetchPage();
  const result = await extractor.extractFromUrl(VIM_URL, {
    fetchPage, deepBudget: 6, timeoutMs: 2000, format: 'all',
  });
  assert.equal(result.ok, true);
  assert.equal(result.provider.key, 'vim');
  assert.equal(result.hls.length, 1);
  assert.equal(result.diag.scraper.pages, 3);

  const hidden = publicExtract(result, false);
  const json = JSON.stringify(hidden);
  assert.equal(hidden.provider, undefined);
  assert.doesNotMatch(json, /Vimeus|SECRETO|upstream\.test|scraper/);
  assert.equal(hidden.streams[0].url, 'https://cdn.test/hls/1080p/master.m3u8?token=xyz');
  assert.equal(hidden.streams[0].headers, undefined);
  const revealed = publicExtract(result, true);
  assert.equal(revealed.provider.label, 'Vimeus');
  assert.doesNotMatch(JSON.stringify(revealed), /SECRETO/, 'ni reveal=1 expone el view_key');
  assert.match(revealed.input, /view_key=\[REDACTADO\]/);
});

test('pipeline: HYDRA_SCRAPE_EMBEDS=1 convierte el iframe de Vimeus en HLS por título', async () => {
  const INFO = {
    imdbId: 'tt0137523', name: 'Fight Club', names: ['Fight Club'], aliases: [],
    year: 1999, tmdbId: '550', type: 'movie', videos: [], source: 'cinemeta',
  };
  const { fetchPage } = deepFetchPage();
  pipeline.resultCache.clear();
  pipeline.scrapeCache.clear();
  const out = await pipeline.resolveStreams({
    id: 'tt0137523', type: 'movie', fresh: true, budgetMs: 20000,
    infoProvider: async () => INFO,
    sources: [pipeline.VIMEUS],
    scrapeEmbeds: true,
    fetchPage,
  });
  assert.equal(out.ok, true);
  assert.equal(out.streams.length, 2);
  const hls = out.streams.find((s) => /master\.m3u8/.test(s.url));
  assert.equal(hls.url, 'https://cdn.test/hls/1080p/master.m3u8?token=xyz');
  assert.equal(hls.source, 'Vimeus');
  assert.equal(hls.headers.Referer, 'https://upstream.test/');
  assert.equal(hls.matchTitle, 'Fight Club');
  assert.ok(out.sources[0].diag.some((d) => d.scrape === true && d.streams === 2));
});

test('pipeline: si el scraper falla conserva el iframe (con HYDRA_EMBEDS=1)', async () => {
  const INFO = {
    imdbId: 'tt0137523', name: 'Fight Club', names: ['Fight Club'], aliases: [],
    year: 1999, tmdbId: '550', type: 'movie', videos: [], source: 'cinemeta',
  };
  const fetchPage = async (u) => ({ url: u, body: '<p>Buscando servidores…</p>' });
  await withEnv({ HYDRA_EMBEDS: '1' }, async () => {
    pipeline.resultCache.clear();
    pipeline.scrapeCache.clear();
    const out = await pipeline.resolveStreams({
      id: 'tt0137523', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO,
      sources: [pipeline.VIMEUS],
      scrapeEmbeds: true,
      fetchPage,
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams[0].kind, 'iframe');
    assert.match(out.streams[0].externalUrl, /vimeus\.com\/e\/movie/);
  });
});

test('pipeline: FacilitoPlay se consulta por defecto pero NO hace red ni iframe', async () => {
  const INFO = {
    imdbId: 'tt0137523', name: 'Fight Club', names: ['Fight Club'], aliases: [],
    year: 1999, tmdbId: '550', type: 'movie', videos: [], source: 'cinemeta',
  };
  let providerCalls = 0;
  let netCalls = 0;
  const spy = {
    ...pipeline.FACILITOPLAY,
    resolveByTmdbId: async (...args) => {
      providerCalls += 1;
      return pipeline.FACILITOPLAY.resolveByTmdbId(...args);
    },
  };
  pipeline.resultCache.clear();
  pipeline.scrapeCache.clear();
  const out = await pipeline.resolveStreams({
    id: 'tt0137523', type: 'movie', fresh: true, budgetMs: 20000,
    infoProvider: async () => INFO,
    sources: [spy],
    fetchPage: async (u) => { netCalls += 1; return { url: u, body: HLS_HTML }; },
  });
  assert.equal(providerCalls, 1, 'v3.10.0: todas las fuentes activas');
  assert.equal(netCalls, 0, 'FacilitoPlay sigue sin abrir su reproductor');
  assert.equal(out.ok, true);
  assert.equal(out.streams[0].kind, 'external');
  assert.equal(out.streams[0].url, undefined);
});

test('scraper: recorre otra configuración cuando encuentra MP4 pero todavía falta HLS', async () => {
  const calls = [];
  const result = await es.scrape(VAP_URL, { deepBudget: 3, fetchPage: async (url) => {
    calls.push(url);
    return { url, body: url === VAP_URL
      ? '<video src="https://cdn.test/pelicula.mp4"></video><iframe src="https://player.test/embed/1"></iframe>'
      : '<script>var file="https://cdn.test/master.m3u8";</script>' };
  } });
  assert.equal(result.diag.hls, 1);
  assert.equal(result.diag.mp4, 1);
  assert.equal(calls.length, 2);
});

test('scraper: respeta presupuesto impar y cuenta errores como intentos', async () => {
  const calls = [];
  const result = await es.scrape(VIM_URL, { deepBudget: 2, fetchPage: async (url) => {
    calls.push(url);
    if (url !== VIM_URL) throw new Error('HTTP 403');
    return { body: '<iframe src="https://one.test/embed/1"></iframe><iframe src="https://two.test/embed/2"></iframe><iframe src="https://three.test/embed/3"></iframe>' };
  } });
  assert.equal(calls.length, 2);
  assert.equal(result.diag.attempts, 2);
  assert.equal(result.diag.errors.length, 1);
});

test('scraper: timeout global no se multiplica por número de páginas', async (t) => {
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const start = Date.now();
  const result = await es.scrape(VAP_URL, { timeoutMs: 100, fetchPage: () => new Promise(() => {}) });
  assert.ok(Date.now() - start < 500);
  assert.equal(result.ok, false);
  assert.match(result.diag.reason, /presupuesto/);
});

test('scraper: MIME confirma HLS/MP4 sin extensión y conserva Referer del embed', async () => {
  for (const [mime, format] of [['application/vnd.apple.mpegurl', 'hls'], ['video/mp4', 'video']]) {
    const result = await es.scrape(VAP_URL, { fetchPage: async () => ({
      url: 'https://cdn.test/signed/token?key=123', directMedia: true, contentType: mime,
    }) });
    assert.equal(result.streams.length, 1);
    assert.equal(result.streams[0].format, format);
    assert.equal(result.streams[0].headers.Referer, 'https://videoapi.la/');
    assert.equal(pipeline.isPlayableResult(result.streams[0]), true);
    const extracted = await extractor.extractFromUrl(VAP_URL, { fetchPage: async () => ({
      url: 'https://cdn.test/signed/token?key=123', directMedia: true, contentType: mime,
    }) });
    assert.equal(extracted.streams[0].format, format);
  }
});

test('scraper: no confunde octet-stream sin extensión con MP4', async () => {
  const result = await es.scrape(VAP_URL, { fetchPage: async () => ({
    url: 'https://cdn.test/file', directMedia: true, contentType: 'application/octet-stream',
  }) });
  assert.equal(result.ok, false);
});

test('scraper: filtro de formato también se aplica a redirecciones directas', async () => {
  const result = await es.scrape(VAP_URL, { formats: ['hls'], fetchPage: async () => ({
    url: 'https://cdn.test/movie.mp4', directMedia: true, contentType: 'video/mp4',
  }) });
  assert.equal(result.streams.length, 0);
});

test('scraper: no reconoce dominios padre como proveedor ni destinos privados', async () => {
  await withEnv({ VIMEUS_ORIGIN: 'https://player.vimeus.com' }, async () => {
    assert.equal(es.detect('https://vimeus.com/e/movie?tmdb=550'), null);
  });
  const result = await es.scrape(VAP_URL, { fetchPage: async () => ({
    url: 'http://127.0.0.1/private', directMedia: true, contentType: 'video/mp4',
  }) });
  assert.equal(result.ok, false);
});
