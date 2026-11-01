'use strict';

/**
 * Embed69: proveedor directo por ID de IMDb. Los tests no tocan la red:
 * se generan páginas con los tres layouts que usa el sitio y se sustituye
 * `global.fetch` para la resolución HLS.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const e69 = require('../lib/embed69');
const pipeline = require('../lib/pipeline');

const HLS = 'https://cdn.example.com/embed69/master.m3u8';
const sha = (s) => crypto.createHash('sha256').update(s).digest();

function fakeRes({ status = 200, body = '' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: { get: () => null, getSetCookie: () => [] },
    text: async () => body,
    body: { cancel: async () => {} },
  };
}

function stubFetch(handler) {
  const orig = global.fetch;
  global.fetch = handler;
  return () => { global.fetch = orig; };
}

// ---------------------------------------------------------------------------
// Rutas y parseo
// ---------------------------------------------------------------------------

test('embed69: el slug usa IMDb y T<N>x<EE> (episodio con 2 dígitos)', () => {
  assert.equal(e69.embedSlug('tt6751668', { movie: true }), 'tt6751668');
  assert.equal(e69.embedSlug('tt13433812', { season: 1, episode: 3 }), 'tt13433812-1x03');
  assert.equal(e69.embedSlug('tt13433812', { season: 2, episode: 12 }), 'tt13433812-2x12');
  assert.equal(e69.embedSlug('kd:algo', { movie: true }), '');
  assert.equal(e69.embedSlug('', {}), '');
});

test('embed69: prueba /video/ y /f/ y admite EMBED69_BASE', () => {
  assert.deepEqual(e69.pageUrls('tt6751668'), [
    'https://embed69.org/video/tt6751668',
    'https://embed69.org/f/tt6751668',
  ]);
  const before = process.env.EMBED69_BASE;
  process.env.EMBED69_BASE = 'https://mirror.example.org/';
  try {
    assert.equal(e69.pageUrls('tt1')[0], 'https://mirror.example.org/video/tt1');
  } finally {
    if (before === undefined) delete process.env.EMBED69_BASE;
    else process.env.EMBED69_BASE = before;
  }
});

test('embed69: parseDataLink admite array y objeto con arrays anidados', () => {
  const sections = [{ video_language: 'LAT', sortedEmbeds: [{ link: 'a' }, { link: 'b' }] }];
  const asArray = `<script>let dataLink = ${JSON.stringify(sections)};</script>`;
  assert.equal(e69.parseDataLink(asArray)[0].sortedEmbeds.length, 2);
  const asObject = `<script>const dataLink = ${JSON.stringify({ lat: sections[0] })};</script>`;
  assert.equal(e69.parseDataLink(asObject)[0].video_language, 'LAT');
  assert.deepEqual(e69.parseDataLink('<html>sin dataLink</html>'), []);
});

// ---------------------------------------------------------------------------
// Layout 1: PoW + AES-256-CBC
// ---------------------------------------------------------------------------

function powFixture(url, lang = 'LAT', server = 'vidhide') {
  const challenge = 'challenge-2026';
  const difficulty = 2;
  const salt = 'salt-69';
  let nonce = 0;
  while (!sha(challenge + nonce).toString('hex').startsWith('00')) nonce++;
  const key = sha(challenge + nonce + salt);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([iv, cipher.update(url, 'utf8'), cipher.final()]).toString('base64');
  const html = `<html><script>
    const POW_CHALLENGE = '${challenge}';
    const POW_DIFFICULTY = ${difficulty};
    const POW_SALT = '${salt}';
    let dataLink = ${JSON.stringify([{
      video_language: lang,
      sortedEmbeds: [{ servername: server, type: 'video', link: encrypted }],
    }])};
  </script></html>`;
  return { html, key, encrypted };
}

test('embed69: resuelve el PoW, descifra AES y etiqueta el idioma', () => {
  const { html, key } = powFixture(HLS, 'ESP', 'vidhide');
  assert.equal(e69.hasPuzzle(html), true);
  assert.ok(Buffer.isBuffer(e69.powKey(html)));
  assert.equal(e69.decodeLink(powFixture(HLS).encrypted, key), HLS);
  const embeds = e69.parsePowEmbeds(html);
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].url, HLS);
  assert.equal(embeds[0].lang, 'ESP');
  assert.equal(embeds[0].server, 'vidhide');
});

test('embed69: un reto con dificultad imposible no se cuelga', () => {
  const html = "<script>const POW_CHALLENGE = 'x'; const POW_DIFFICULTY = 12; const POW_SALT = 'y';</script>";
  const t0 = Date.now();
  assert.equal(e69.powKey(html), null);
  assert.ok(Date.now() - t0 < 4000);
});

// ---------------------------------------------------------------------------
// Layout 2: link tipo JWT  |  Layout 3: /video/ plano
// ---------------------------------------------------------------------------

test('embed69: decodifica link tipo JWT (payload base64 con {link})', () => {
  const payload = Buffer.from(JSON.stringify({ link: HLS })).toString('base64url');
  const jwt = `hdr.${payload}.sig`;
  const html = `<script>let dataLink = ${JSON.stringify([{
    video_language: 'SUB', sortedEmbeds: [{ servername: 'streamwish', link: jwt }],
  }])};</script>`;
  const embeds = e69.parsePowEmbeds(html);
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].url, HLS);
  assert.equal(embeds[0].lang, 'SUB');
});

test('embed69: parsea /video/ plano con pestañas de idioma', () => {
  const html = `
    <li class="SLD_A" data-lang="0"><img src="/assets/lang/LAT.png"></li>
    <li class="SLD_B" data-lang="1"><img src="/assets/lang/ESP.png"></li>
    <button onclick="playServerVast('https://vidhide.com/e/a');" data-lang="0">Vidhide</button>
    <button data-lang="1" onclick="playServerVast('https://hglink.to/e/b');">StreamWish</button>`;
  const embeds = e69.parseVideoPage(html, 'https://embed69.org/video/tt1');
  assert.equal(embeds.length, 2);
  assert.equal(embeds[0].lang, 'LAT');
  assert.equal(embeds[1].lang, 'ESP');
  assert.equal(embeds[0].url, 'https://vidhide.com/e/a');
});

test('embed69: descarta enlaces de descarga y deduce el layout', () => {
  const html = `<script>let dataLink = ${JSON.stringify([{
    video_language: 'LAT',
    sortedEmbeds: [
      { servername: 'download', type: 'video', link: 'https://mega.nz/file/x' },
      { servername: 'vidhide', type: 'download', link: HLS },
      { servername: 'vidhide', type: 'video', link: HLS },
    ],
  }])};</script>`;
  const embeds = e69.parseEmbeds(html, 'https://embed69.org/f/tt1');
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].url, HLS);
});

// ---------------------------------------------------------------------------
// Resolución a HLS
// ---------------------------------------------------------------------------

test('embed69: getStreams devuelve HLS etiquetado como Embed69 (sin red real)', async () => {
  e69.streamCache.clear();
  const page = `<html><body>
    <li class="SLD_A" data-lang="0"><img src="/lang/LAT.png"></li>
    <button onclick="playServerVast('${HLS}');" data-lang="0">Servidor 1</button>
    ${'<p>relleno</p>'.repeat(50)}
  </body></html>`;
  const calls = [];
  const restore = stubFetch(async (url) => {
    calls.push(String(url));
    if (String(url).includes('.m3u8')) {
      return fakeRes({ body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720\n720.m3u8\n' });
    }
    return fakeRes({ body: page });
  });
  try {
    const out = await e69.getStreams({ imdbId: 'tt6751668', movie: true });
    assert.equal(out.length, 1);
    assert.equal(out[0].url, HLS);
    assert.equal(out[0].source, 'Embed69');
    assert.equal(out[0].audio, 'Latino');
    assert.ok(calls.some((u) => u.includes('/video/tt6751668')));
    assert.equal(out.diag.embeds, 1);
  } finally {
    restore();
    e69.streamCache.clear();
  }
});

test('embed69: sin título devuelve [] y diagnóstico, sin lanzar excepción', async () => {
  e69.streamCache.clear();
  const restore = stubFetch(async () => fakeRes({ body: '<html><body>Sin contenido</body></html>'.padEnd(700, ' ') }));
  try {
    const out = await e69.getStreams({ imdbId: 'tt9999999', movie: true });
    assert.equal(out.length, 0);
    assert.match(out.diag.reason, /sin embeds/);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Integración con el pipeline
// ---------------------------------------------------------------------------

const INFO = {
  imdbId: 'tt6751668', name: 'Parasite', names: ['Parasite'], aliases: [],
  year: 2019, tmdbId: '496243', type: 'movie', videos: [], source: 'cinemeta',
};

test('pipeline: embed69 está registrada, admite películas y no busca por título', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'e69');
  assert.ok(src, 'falta la fuente e69 en ALL_SOURCES');
  assert.equal(src.label, 'Embed69');
  assert.equal(src.supportsMovies, true);
  assert.equal(src.skipSearch, true);
  assert.equal(typeof src.resolveById, 'function');
  assert.equal(src.label, pipeline.EMBED69.label);
});

test('pipeline: resolveById se ejecuta en películas sin pasar por el buscador', async () => {
  pipeline.resultCache.clear();
  const original = e69.getStreams;
  const seen = [];
  e69.getStreams = async (opts) => {
    seen.push(opts);
    return [{ url: HLS, quality: '720p', server: 'Vidhide', audio: 'Latino', headers: {} }];
  };
  try {
    const out = await pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO,
      sources: [pipeline.EMBED69],
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams[0].source, 'Embed69');
    assert.equal(out.streams[0].matchedEpisode, null, 'las películas no llevan E0');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].imdbId, 'tt6751668');
    assert.equal(seen[0].movie, true);
    assert.equal(out.search.length, 0, 'no debe consultar buscadores');
    assert.ok(out.sources.some((s) => s.direct && s.query === 'imdb:tt6751668'));
  } finally {
    e69.getStreams = original;
    pipeline.resultCache.clear();
  }
});

test('pipeline: embed69 suma streams aunque otra web ya encontró HLS', async () => {
  pipeline.resultCache.clear();
  const original = e69.getStreams;
  e69.getStreams = async () => [{ url: HLS, quality: '720p', server: 'Vidhide', headers: {} }];
  const other = {
    key: 'fake', label: 'Fake', supportsMovies: true,
    search: async () => [{ title: 'Parasite', year: 2019, ref: 'p' }],
    resolve: async () => [{ url: 'https://cdn.example.com/otro/master.m3u8', quality: '1080p', server: 'Otro' }],
  };
  try {
    const out = await pipeline.resolveStreams({
      id: 'tt6751668', type: 'movie', fresh: true, budgetMs: 20000,
      infoProvider: async () => INFO,
      sources: [other, pipeline.EMBED69],
    });
    assert.equal(out.ok, true);
    assert.equal(out.streams.length, 2);
    assert.ok(out.streams.some((s) => s.source === 'Embed69'));
  } finally {
    e69.getStreams = original;
    pipeline.resultCache.clear();
  }
});

// ---------------------------------------------------------------------------
// Servidores típicos de embed69 reconocidos por el resolvedor común
// ---------------------------------------------------------------------------

test('embed69: los mirrors que entrega se clasifican en la familia correcta', () => {
  const { classify } = require('../lib/resolvers');
  assert.equal(classify('hglink.to'), 'streamwish');
  assert.equal(classify('minochinos.com'), 'vidhide');
  assert.equal(classify('dintezuvio.com'), 'vidhide');
  assert.equal(classify('vibuxer.com'), 'packed');
});

test('embed69: parseDataLink no se corta si una URL lleva ";"', () => {
  const url = 'https://cdn.example.com/master.m3u8?token=a;b=2';
  const html = `<script>let dataLink = ${JSON.stringify([{
    video_language: 'LAT', sortedEmbeds: [{ servername: 'vidhide', link: url }],
  }])};</script>`;
  const embeds = e69.parseEmbeds(html, 'https://embed69.org/f/tt1');
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].url, url);
});
