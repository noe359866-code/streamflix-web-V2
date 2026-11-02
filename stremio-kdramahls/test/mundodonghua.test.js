'use strict';

/**
 * Mundo Donghua: catálogo completo como buscador, fichas `/donghua/<slug>`,
 * episodios `/ver/<slug>/<n>` y servidores empaquetados (packer de Dean
 * Edwards). Los tests usan HTML inyectado, sin red.
 */

process.env.VERIFY_HLS = '0'; // no salir a comprobar los .m3u8 de mentira

const test = require('node:test');
const assert = require('node:assert/strict');

const mdh = require('../lib/mundodonghua');
const pipeline = require('../lib/pipeline');

const BASE = 'https://www.mundodonghua.com';

// ---------------------------------------------------------------------------
// Packer de Dean Edwards (para reproducir el HTML real del sitio)
// ---------------------------------------------------------------------------

const B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function toBase(n) {
  let s = '';
  let v = n;
  do {
    s = B62[v % 62] + s;
    v = Math.floor(v / 62);
  } while (v > 0);
  return s;
}

/** Empaqueta `payload` igual que el sitio, para probar `unpackAll`. */
function pack(payload) {
  const words = [...new Set(payload.match(/[A-Za-z0-9_$]+/g) || [])]
    .filter((w) => !/^[0-9]+$/.test(w));
  const index = new Map(words.map((w, i) => [w, i]));
  const packed = payload.replace(/[A-Za-z0-9_$]+/g, (w) => (index.has(w) ? toBase(index.get(w)) : w));
  return `eval(function(p,a,c,k,e,d){e=function(c){return c};return p}('${packed}',62,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CATALOGUE = `
<div class="md-grid">
  <div class="md-card">
    <a href="/donghua/renegade-immortal">
      <img src="/images/lazy.svg" data-src="${BASE}/thumbs/R/Renegade_Immortal/4649eq2hus4_0bn0nc0s.jpeg" alt="Renegade Immortal">
      <span class="md-card-type">Donghua</span>
      <h3 class="md-card-title">Renegade Immortal</h3>
      <span class="md-card-meta">2023</span>
    </a>
  </div>
  <div class="md-card">
    <a href="https://www.mundodonghua.com/donghua/doupo-cangqiong-8">
      <img data-src="${BASE}/thumbs/D/Doupo_Cangqiong_8/707hnc79cyn_grx1rkju.jpeg" alt="Doupo Cangqiong 8">
      <span class="md-card-type">Donghua</span>
      <h3 class="md-card-title">Doupo Cangqiong 8</h3>
    </a>
  </div>
  <div class="md-card">
    <a href="/donghua/perfect-world-nueve-catastrofes-incineran-el-cielo">
      <img data-src="${BASE}/thumbs/P/Perfet_World/7301s4955t8_x9a1c85j.jpg" alt="Perfect World: Nueve Catástrofes">
      <span class="md-card-type">Película</span>
      <h3 class="md-card-title">Perfect World: Nueve Catástrofes Incineran el Cielo</h3>
      <span class="md-card-meta">2026</span>
    </a>
  </div>
  <div class="md-card">
    <a href="/donghua/renegade-immortal">
      <img data-src="${BASE}/thumbs/R/Renegade_Immortal/4649eq2hus4_0bn0nc0s.jpeg" alt="Renegade Immortal">
    </a>
  </div>
  <a href="/genero/Acci%C3%B3n">Acción</a>
  <a href="/lista-episodios">Ver más</a>
</div>`;

const DETAIL = `
<html><head>
<meta property="og:title" content="Renegade Immortal - Mundo Donghua">
<meta property="og:image" content="${BASE}/thumbs/R/Renegade_Immortal/4649eq2hus4_0bn0nc0s.jpeg">
</head><body>
<h1>Renegade Immortal</h1>
<p><strong>Tipo:</strong> Donghua</p>
<p>164 episodios</p>
<ul class="md-episode-list">
  <li class="md-episode-item" data-ep="164"><a href="/ver/renegade-immortal/164">Renegade Immortal - 164</a></li>
  <li class="md-episode-item" data-ep="163"><a href="/ver/renegade-immortal/163">Renegade Immortal - 163</a></li>
  <li class="md-episode-item"><a href="${BASE}/ver/renegade-immortal/162">Renegade Immortal - 162</a></li>
</ul>
</body></html>`;

const EPISODE = `
<html><body>
<div class="md-player-container">
  <div class="md-server-tabs">
    <button class="md-server-tab" id="asura_tab">Asura <span class="ads">ADS</span></button>
    <button class="md-server-tab" id="streamwish_tab">StreamWish <span class="ads">ADS</span></button>
    <button class="md-server-tab" id="voe_tab">VOE</button>
  </div>
  <div class="md-player-body"></div>
</div>
<script>
${pack('$("#streamwish_tab").on("click",function(){ $("#player").html(\'<iframe src="https://streamwish.to/e/8f3k2lm9xq" allowfullscreen></iframe>\'); });')}
${pack('$("#voe_tab").on("click",function(){ $("#player").html(\'<iframe src="https://cdn.voe.test/1080p/master.m3u8" allowfullscreen></iframe>\'); });')}
</script>
<iframe src="https://ads.example.com/banner"></iframe>
<iframe src="https://www.mundodonghua.com/comentarios"></iframe>
</body></html>`;

/** Mismo episodio sin el embed de StreamWish: el test no sale a la red. */
const EPISODE_HLS = `
<html><body>
<button class="md-server-tab" id="voe_tab">VOE</button>
<script>${pack('$("#voe_tab").on("click",function(){ $("#player").html(\'<iframe src="https://cdn.voe.test/1080p/master.m3u8"></iframe>\'); });')}</script>
</body></html>`;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('mundodonghua: parsea el catálogo (título, carátula, película vs serie)', () => {
  const list = mdh.parseCatalogue(CATALOGUE, `${BASE}/busquedas/?donghua=`);
  assert.equal(list.length, 3, 'dedupe por slug y sin enlaces de navegación');
  const rene = list.find((c) => c.slug === 'renegade-immortal');
  assert.equal(rene.title, 'Renegade Immortal');
  assert.equal(rene.kind, 'series');
  assert.ok(rene.poster.includes('Renegade_Immortal'));
  assert.equal(rene.year, 2023);
  const movie = list.find((c) => c.slug === 'perfect-world-nueve-catastrofes-incineran-el-cielo');
  assert.equal(movie.kind, 'movie', 'la etiqueta "Película" marca la ficha como película');
});

test('mundodonghua: el buscador filtra el catálogo completo en memoria', async () => {
  const calls = [];
  const fetchPage = async (url) => {
    calls.push(url);
    return { body: CATALOGUE, url };
  };
  mdh.catalogueCache.clear();
  const hits = await mdh.searchShows('doupo', { fetchPage });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].slug, 'doupo-cangqiong-8');
  assert.equal(calls.length, 1, 'una sola descarga del catálogo');
  const again = await mdh.searchShows('renegade immortal', { fetchPage });
  assert.equal(again[0].slug, 'renegade-immortal');
  assert.equal(calls.length, 1, 'el catálogo se cachea 15 min');
  assert.deepEqual(await mdh.searchShows('no-existe-este-titulo', { fetchPage }), []);
  mdh.catalogueCache.clear();
});

test('mundodonghua: ficha con episodios (data-ep y URL)', () => {
  const meta = mdh.parseMeta(DETAIL, 'renegade-immortal');
  assert.equal(meta.title, 'Renegade Immortal');
  assert.equal(meta.kind, 'series');
  assert.ok(meta.poster.includes('Renegade_Immortal'));
  assert.deepEqual(meta.episodes.map((e) => e.episode), [162, 163, 164]);
  assert.equal(meta.episodes[2].url, `${BASE}/ver/renegade-immortal/164`);
});

test('mundodonghua: servidores empaquetados -> iframe con etiqueta de pestaña', () => {
  const servers = mdh.parseServers(EPISODE, `${BASE}/ver/renegade-immortal/164`);
  const urls = servers.map((s) => s.url);
  assert.ok(urls.includes('https://streamwish.to/e/8f3k2lm9xq'), 'desempaca el bloque de StreamWish');
  assert.ok(urls.includes('https://cdn.voe.test/1080p/master.m3u8'), 'y el de VOE');
  assert.equal(servers.find((s) => s.url.includes('streamwish')).server, 'StreamWish');
  assert.equal(servers.some((s) => /ads\.example\.com/.test(s.url)), false, 'los anuncios fuera');
  assert.equal(servers.some((s) => /mundodonghua\.com/.test(s.url)), false, 'los iframes del propio sitio fuera');
});

test('mundodonghua: getStreams entrega HLS del episodio pedido', async () => {
  mdh.streamCache.clear();
  mdh.metaCache.clear();
  const seen = [];
  const fetchPage = async (url) => {
    seen.push(url);
    if (url.includes('/donghua/')) return { body: DETAIL, url: `${BASE}/donghua/renegade-immortal` };
    if (url.includes('/ver/renegade-immortal/163')) return { body: EPISODE_HLS, url };
    return { body: '', url };
  };
  const list = await mdh.getStreams('renegade-immortal', { season: 1, episode: 163 }, { fetchPage });
  assert.ok(seen.includes(`${BASE}/ver/renegade-immortal/163`), 'abre el episodio exacto');
  assert.equal(list.length, 1, 'un solo .m3u8, sin duplicados');
  assert.equal(list[0].url, 'https://cdn.voe.test/1080p/master.m3u8');
  assert.equal(list[0].source, 'MundoDonghua');
  assert.equal(list[0].audio, 'Sub Español');
  assert.equal(list.diag.hls, 1);
  mdh.streamCache.clear();
});

test('mundodonghua: getStreams entrega MP4/WebM directos si el sitio los publica', async () => {
  mdh.streamCache.clear();
  const page = `<html><body>
    <video controls><source src="https://cdn.example.com/renegade-164.mp4?token=abc" label="1080p"></video>
    <video controls><source src="https://cdn.example.com/renegade-164.webm"></video>
  </body></html>`;
  const fetchPage = async (url) => {
    if (url.includes('/donghua/')) return { body: DETAIL, url: `${BASE}/donghua/renegade-immortal` };
    return { body: page, url };
  };
  const list = await mdh.getStreams('renegade-immortal', { season: 1, episode: 164 }, { fetchPage });
  const videos = list.filter((r) => r.kind === 'video');
  assert.equal(videos.length, 2);
  assert.ok(videos.every((v) => v.source === 'MundoDonghua'));
  mdh.streamCache.clear();
});

test('mundodonghua: un episodio que la ficha aún no lista se compone por URL', async () => {
  mdh.streamCache.clear();
  const fetchPage = async (url) => {
    if (url.includes('/donghua/')) return { body: DETAIL, url: `${BASE}/donghua/renegade-immortal` };
    return { body: EPISODE, url };
  };
  const seen = [];
  const list = await mdh.getStreams('renegade-immortal', { season: 1, episode: 165 }, {
    fetchPage: async (url) => {
      seen.push(url);
      if (url.includes('/donghua/')) return { body: DETAIL, url: `${BASE}/donghua/renegade-immortal` };
      return { body: EPISODE_HLS, url };
    },
  });
  assert.ok(seen.includes(`${BASE}/ver/renegade-immortal/165`), 'compone /ver/<slug>/165');
  assert.equal(list.diag.composedEpisode, true);
  assert.equal(list.length, 1);
  mdh.streamCache.clear();
});

test('mundodonghua: registrada en el pipeline como fuente con películas', () => {
  const src = pipeline.ALL_SOURCES.find((s) => s.key === 'mdh');
  assert.ok(src, 'falta mdh en ALL_SOURCES');
  assert.equal(src.supportsMovies, true);
  assert.equal(src.label, 'MundoDonghua');
  assert.ok(!pipeline.DEFAULT_SOURCES.includes(src));
});
