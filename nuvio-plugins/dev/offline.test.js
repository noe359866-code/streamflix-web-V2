#!/usr/bin/env node
/**
 * dev/offline.test.js — pruebas sin red de las piezas críticas.
 *   node dev/offline.test.js
 *
 *  · utilidades de texto y scoring
 *  · SHA-256 / AES-256-CBC / HMAC contra node:crypto
 *  · unpacker de P.A.C.K.E.R. y parser de `dataLink` cifrado
 *  · URL del catálogo VideoAPI por id de TMDB
 *  · integración de los 4 providers con un `fetch` simulado (sin red)
 */

const assert = require("assert");
const nc = require("crypto");

const core = require("../lib/core.js");
const cryptoLib = require("../lib/crypto.js");
const resolvers = require("../lib/resolvers.js");
const players = require("../lib/players.js");

let passed = 0;
// Todas las pruebas corren EN SERIE: las que usan mockFetch() instalan su
// propio global.fetch y no deben pisarse entre sí.
const queue = [];

function check(name, err) {
  if (err) {
    console.error(`✖ ${name}\n  ${err.stack || err.message}`);
    process.exitCode = 1;
    return;
  }
  passed += 1;
  console.log(`✔ ${name}`);
}

/** Encola una prueba (síncrona o que devuelve promesa). */
function test(name, fn) {
  queue.push(() =>
    Promise.resolve()
      .then(fn)
      .then(() => check(name))
      .catch((err) => check(name, err))
  );
}

function runQueue() {
  return queue.reduce((chain, task) => chain.then(task), Promise.resolve());
}

/* ------------------------------------------------------------- utilidades */

test("normalize quita acentos y signos", () => {
  assert.strictEqual(core.normalize("Spider-Man: No Way Home (2021)"), "spider man no way home 2021");
  assert.strictEqual(core.normalize("Ñandú"), "nandu");
});

test("cleanTitle limpia prefijos de los sitios", () => {
  assert.strictEqual(core.cleanTitle("Ver Venom: El último baile online"), "Venom: El último baile");
});

test("absoluteUrl resuelve rutas y esquemas", () => {
  assert.strictEqual(core.absoluteUrl("https://a.com/x/y", "/z"), "https://a.com/z");
  assert.strictEqual(core.absoluteUrl("https://a.com/x/y", "z.js"), "https://a.com/x/z.js");
  assert.strictEqual(core.absoluteUrl("https://a.com/x", "//cdn.com/a.js"), "https://cdn.com/a.js");
});

test("extractCards saca fichas de un HTML de búsqueda", () => {
  const html = `
    <article class="item">
      <div class="poster"><a href="/pelicula/venom-el-ultimo-baile"><img src="a.jpg" alt="Venom"></a></div>
      <div class="data"><h3><a href="/pelicula/venom-el-ultimo-baile">Venom: El último baile</a></h3><span>2024</span></div>
    </article>
    <article class="item">
      <div class="data"><h3><a href="/serie/stranger-things">Stranger Things</a></h3><span>2016</span></div>
    </article>`;
  const cards = core.extractCards(html, {
    kindOf: (href) => (/\/pelicula\//.test(href) ? "movie" : /\/serie\//.test(href) ? "series" : null),
  });
  assert.strictEqual(cards.length, 2);
  assert.deepStrictEqual(
    cards.map((c) => [c.title, c.kind, c.year]),
    [
      ["Venom: El último baile", "movie", 2024],
      ["Stranger Things", "series", 2016],
    ]
  );
});

test("pickCandidate prefiere el título y año correctos", () => {
  const best = core.pickCandidate(
    [
      { title: "Stranger Things: Relatos del 85", kind: "series", year: 2026 },
      { title: "Stranger Things", kind: "series", year: 2016 },
    ],
    { titles: ["Stranger Things"], year: 2016 },
    false
  );
  assert.strictEqual(best.year, 2016);
});

/* ------------------------------------------------------------------ crypto */

test("sha256Bytes coincide con node:crypto", () => {
  for (const text of ["", "abc", "LINK_CHALLENGE" + "SALT", "x".repeat(300)]) {
    assert.strictEqual(cryptoLib.sha256Hex(text), nc.createHash("sha256").update(text).digest("hex"));
  }
});

test("aes-256-cbc descifra un payload con IV al inicio", () => {
  const key = nc.randomBytes(32);
  const iv = nc.randomBytes(16);
  const cipher = nc.createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update("https://cdn.example/master.m3u8", "utf8"), cipher.final()]);
  const payload = Buffer.concat([iv, encrypted]).toString("base64");
  assert.strictEqual(cryptoLib.decryptIvPrefixed(payload, [...key]), "https://cdn.example/master.m3u8");
});

test("hmacSha256Hex coincide con node:crypto", () => {
  assert.strictEqual(
    cryptoLib.hmacSha256Hex("secreto", "movie:550:1700000000"),
    nc.createHmac("sha256", "secreto").update("movie:550:1700000000").digest("hex")
  );
});

/* --------------------------------------------------------- packer / vidurl */

/** Genera un bloque P.A.C.K.E.R. (formato clásico con payload entre comillas). */
function packer(payload, words, radix) {
  return (
    "eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}" +
    "k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}" +
    "return p}('" +
    payload.replace(/'/g, "\\'") +
    "'," +
    (radix || words.length) +
    "," +
    words.length +
    ",'" +
    words.join("|") +
    "'" +
    ".split('|'),0,{}))"
  );
}

test("unpackAll desempaca P.A.C.K.E.R. sin eval", () => {
  const packed = packer("var links={};", ["var", "links", "{}"]);
  const blocks = resolvers.unpackAll(packed);
  assert.strictEqual(blocks.length, 1, "no desempacó nada");
  assert.ok(blocks[0].indexOf("var links") >= 0, blocks[0]);
});

test("parseVidurlPage descifra dataLink con LINK_CHALLENGE + LINK_SALT", () => {
  const challenge = "abc123";
  const salt = "xyz789";
  const key = cryptoLib.sha256Bytes(cryptoLib.utf8ToBytes(challenge + salt));
  const iv = nc.randomBytes(16);
  const cipher = nc.createCipheriv("aes-256-cbc", Buffer.from(key), iv);
  const encrypted = Buffer.concat([cipher.update("https://vidhide.example/e/xyz", "utf8"), cipher.final()]);
  const link = Buffer.concat([iv, encrypted]).toString("base64");

  const html = `
    <script>
      const LINK_CHALLENGE = '${challenge}';
      const LINK_SALT = '${salt}';
      let dataLink = [{"video_language":"LAT","sortedEmbeds":[{"servername":"vidhide","link":"${link}"}]}];
    </script>`;
  const embeds = resolvers.parseVidurlPage(html);
  assert.strictEqual(embeds.length, 1);
  assert.strictEqual(embeds[0].link, "https://vidhide.example/e/xyz");
  assert.strictEqual(embeds[0].lang, "LAT");
});

test("players.mmEmbedUrl arma las rutas del player", () => {
  assert.strictEqual(players.mmEmbedUrl("550", "movie"), "https://api.moviemaster.lat/e/movie/550");
  assert.strictEqual(players.mmEmbedUrl("1399", "tv", 2, 5), "https://api.moviemaster.lat/e/tv/1399/2/5");
});

/* --------------------------------------------------------------- fetch falso */

function mockFetch(routes) {
  const original = global.fetch;
  // Las rutas se evalúan en orden: una función recibe (url, init) y puede
  // devolver `undefined` para dejar pasar la petición a la siguiente regla.
  global.fetch = async (url, init) => {
    // Los ids de Stremio llevan ":" (tt…:1:1) y viajan codificados.
    let target = String(url);
    try {
      target = decodeURIComponent(target);
    } catch (e) {}
    let body;
    let routed = false;
    for (const key of Object.keys(routes)) {
      if (!target.includes(key)) continue;
      const raw = routes[key];
      const candidate = typeof raw === "function" ? raw(target, init) : raw;
      if (candidate === undefined) continue;
      body = candidate;
      routed = true;
      break;
    }
    if (!routed) {
      return {
        ok: false,
        status: 404,
        url: target,
        headers: { get: () => "" },
        text: async () => "",
        json: async () => null,
      };
    }
    const isJson = String(body).trim().startsWith("{") || String(body).trim().startsWith("[");
    return {
      ok: true,
      status: 200,
      url: target,
      headers: { get: () => (isJson ? "application/json" : "text/html") },
      json: async () => JSON.parse(body),
      text: async () => body,
    };
  };
  const installed = global.fetch;
  return () => {
    if (global.fetch === installed) global.fetch = original;
  };
}

async function integration() {
  console.log("\n--- integración (fetch simulado)");

  /* FlixLatam: TMDB -> search -> ficha -> vidurl cifrado -> VidHide -> HLS */
  const challenge = "chal";
  const salt = "salt";
  const key = cryptoLib.sha256Bytes(cryptoLib.utf8ToBytes(challenge + salt));
  const iv = nc.randomBytes(16);
  const cipher = nc.createCipheriv("aes-256-cbc", Buffer.from(key), iv);
  const encryptedLink = Buffer.concat([
    iv,
    Buffer.concat([cipher.update("https://vidhide.example/e/abc", "utf8"), cipher.final()]),
  ]).toString("base64");
  const packed = packer('var links={"hls4":"https://cdn.example/hls/master.m3u8"}', [
    "var",
    "links",
    '{"hls4":"https://cdn.example/hls/master.m3u8"}',
  ]);

  let restore = mockFetch({
    "api.themoviedb.org/3/movie/550": JSON.stringify({
      title: "Venom: El último baile",
      original_title: "Venom: The Last Dance",
      release_date: "2024-10-25",
    }),
    "/search?s=": (target) =>
      target.includes("api.themoviedb.org") ? undefined : '<article class="item"><div class="data"><h3><a href="/pelicula/venom-el-ultimo-baile">Venom: El último baile</a></h3><span>2024</span></div></article>',
    "/pelicula/venom-el-ultimo-baile": '<html><div class="play"><iframe src="/vidurl/abc123/"></iframe></div></html>',
    "/vidurl/abc123/": () =>
      `<script>const LINK_CHALLENGE = '${challenge}';const LINK_SALT = '${salt}';` +
      `let dataLink = [{"video_language":"LAT","sortedEmbeds":[{"servername":"vidhide","link":"${encryptedLink}"}]}];</script>`,
    "vidhide.example/e/abc": `<html><script>${packed}</script></html>`,
  });

  try {
    const flix = require("../providers/flixlatam.js");
    const streams = await flix.getStreams("550", "movie", null, null);
    assert.strictEqual(streams.length, 1, `esperaba 1 stream, llegaron ${streams.length}`);
    assert.strictEqual(streams[0].url, "https://cdn.example/hls/master.m3u8");
    assert.ok(streams[0].name.indexOf("FlixLatam") === 0, streams[0].name);
    console.log("✔ FlixLatam: search -> ficha -> vidurl AES -> VidHide -> HLS");
  } finally {
    restore();
  }

  /* MovieMaster: TMDB -> search -> temporada -> PM_UI -> /servers -> /video */
  restore = mockFetch({
    "api.themoviedb.org/3/tv/1399": JSON.stringify({
      name: "Juego de Tronos",
      original_name: "Game of Thrones",
      first_air_date: "2011-04-17",
    }),
    "/search?q=": (target) => (target.includes("api.themoviedb.org") ? undefined : '<a href="/series/juego-de-tronos">Juego de Tronos</a>'),
    "/series/juego-de-tronos/season/1/episode/1": () =>
      '<div data-embed="&lt;iframe src=&#34;https://api.moviemaster.lat/e/tv/1399/1/1&#34;' +
      ' data-pass=&#34;https://demo.moviemaster.lat/pass/1&#34;&gt;&lt;/iframe&gt;"></div>',
    "api.moviemaster.lat/e/tv/1399/1/1": '<script>window.PM_UI="ui-123";</script>',
    "api.moviemaster.lat/servers?": JSON.stringify({
      servers: [
        { id: "s1", lang: "LAT" },
        { id: "s2", lang: "ESP" },
      ],
    }),
    "api.moviemaster.lat/video?": (target) =>
      JSON.stringify({
        url: target.includes("embed=s2")
          ? "https://cdn.example/mm/esp.m3u8"
          : "https://cdn.example/mm/lat.m3u8",
        quality: "1080p",
      }),
  });

  try {
    const mm = require("../providers/moviemaster.js");
    const streams = await mm.getStreams("1399", "tv", 1, 1);
    assert.strictEqual(streams.length, 2, `esperaba 2 streams, llegaron ${streams.length}`);
    assert.ok(streams[0].title.indexOf("T1E1") >= 0, streams[0].title);
    assert.ok(streams.some((s) => s.name.indexOf("Latino") >= 0), "falta latino");
    assert.ok(streams.some((s) => s.name.indexOf("Castellano") >= 0), "falta castellano");
    console.log("✔ MovieMaster: search -> temporada -> PM_UI -> servers -> video");
  } finally {
    restore();
  }

  /* PelisJuanita: API de búsqueda -> ficha -> episodios -> player -> HLS */
  restore = mockFetch({
    "api.themoviedb.org/3/tv/66732": JSON.stringify({ name: "Stranger Things", first_air_date: "2016-07-15" }),
    "/api/rest/v1/search?q=": JSON.stringify({
      items: [
        {
          title: "Stranger Things",
          kind: "serie",
          slug: "stranger-things-2016",
          catalog_item_id: 4836,
          tmdb_id: 66732,
          year: 2016,
        },
      ],
    }),
    "/api/rest/v1/content/series/stranger-things-2016": JSON.stringify({
      item: { catalog_item_id: 4836, player_url: "https://videoapp.mov/e/tv/66732/1/0" },
    }),
    "/api/rest/v1/episodes?item_id=4836": JSON.stringify({
      episodes: [{ season: 1, episode: 1, player_url: "https://videoapp.mov/e/tv/66732/1/1" }],
    }),
    "videoapp.mov/e/tv/66732/1/1": '<iframe src="https://videoapi.la/embed/abc"></iframe>',
    "videoapi.la/embed/abc": '<script>var player = { file: "https://cdn.example/pj/master.m3u8" };</script>',
  });

  try {
    const pj = require("../providers/pelisjuanita.js");
    const streams = await pj.getStreams("66732", "tv", 1, 1);
    assert.ok(streams.length >= 1, "sin streams de PelisJuanita");
    assert.strictEqual(streams[0].url, "https://cdn.example/pj/master.m3u8");
    console.log("✔ PelisJuanita: API -> episodio -> player -> HLS");
  } finally {
    restore();
  }

  /* VideoAPI: TMDB id -> player -> intersticial #playback -> HLS */
  const pbHtml =
    '<form id="playback" action="/playback" method="post">' +
    '<input type="hidden" name="t" value="tok-vapp"></form>';

  restore = mockFetch({
    "api.themoviedb.org/3/movie/550": JSON.stringify({ title: "Venom", release_date: "2018-10-03" }),
    "videoapp.mov/e/movie/550": () => pbHtml,
    "videoapp.mov/playback": () =>
      '<script>var cfg = { file: "https://cdn.example/vapp/master.m3u8" };</script>',
  });

  try {
    const vapp = require("../providers/videoapp.js");
    const streams = await vapp.getStreams("550", "movie", null, null);
    assert.ok(streams.length >= 1, "sin streams de VideoAPI");
    assert.strictEqual(streams[0].url, "https://cdn.example/vapp/master.m3u8");
    console.log("✔ VideoAPI: TMDB id -> player -> HLS");
  } finally {
    restore();
  }

  /* SoloLatino: buscar -> ficha -> token del server -> Vimeos -> HLS */
  restore = mockFetch({
    "api.themoviedb.org/3/movie/912649": JSON.stringify({
      title: "Venom: El último baile",
      original_title: "Venom: The Last Dance",
      release_date: "2024-10-25",
      external_ids: { imdb_id: "tt16366836" },
    }),
    "/buscar?q=": () =>
      '<div class="card"><a href="/pelicula/venom-el-ultimo-baile">x</a><p class="card__title">Venom: El último baile</p><span>2024</span></div>',
    "/pelicula/venom-el-ultimo-baile": () =>
      '<meta name="csrf-token" content="tok-csrf">' +
      '<button class="btn server-btn" data-player-token="tok-1" data-lang="Latino">Latino</button>' +
      '<button class="btn server-btn" data-player-token="tok-2" data-lang="Castellano">Premium</button>',
    "/api/player-url": (target, init) => {
      const payload = JSON.parse(init.body);
      return payload.t === "tok-1" ? JSON.stringify({ url: "https://vimeos.net/embed-solo.html" }) : JSON.stringify({});
    },
    "vimeos.net/embed-solo.html": () => '<script>var player={"file":"https://cdn.example/solo/master.m3u8"}</script>',
    "opensubtitles-v3.strem.io": JSON.stringify({ subtitles: [{ url: "https://subs5.strem.io/solo.srt", lang: "spa" }] }),
  });

  try {
    const solo = require("../providers/sololatino.js");
    const streams = await solo.getStreams("912649", "movie", null, null);
    assert.ok(streams.length >= 1, "sin streams de SoloLatino");
    assert.strictEqual(streams[0].url, "https://cdn.example/solo/master.m3u8");
    assert.ok(streams[0].name.indexOf("SoloLatino") === 0, streams[0].name);
    assert.strictEqual(streams[0].subtitles.length, 1);
    console.log("✔ SoloLatino: buscar -> token -> Vimeos -> HLS + subtítulos");
  } finally {
    restore();
  }

  /* Cuevana 3: search API -> episodio -> player.php -> StreamWish -> HLS */
  restore = mockFetch({
    "api.themoviedb.org/3/tv/66732": JSON.stringify({
      name: "Stranger Things",
      original_name: "Stranger Things",
      first_air_date: "2016-07-15",
      external_ids: { imdb_id: "tt4574334" },
    }),
    "/wp-api/v1/search?q=": () =>
      JSON.stringify({
        data: {
          posts: [
            { _id: 48251, title: "Stranger Things: Relatos del 85 (2026)", slug: "stranger-things-relatos-del-85-2026", type: "tvshows", release_date: "2026-04-23" },
            { _id: 3537, title: "Stranger Things (2016)", slug: "stranger-things-2016", type: "tvshows", release_date: "2016-07-15" },
          ],
        },
      }),
    "/wp-api/v1/single/tvshows": () => JSON.stringify({ data: { _id: 3537, title: "Stranger Things (2016)", slug: "stranger-things-2016", type: "tvshows" } }),
    "/wp-api/v1/single/episodes/list": () =>
      JSON.stringify({ data: { posts: [{ _id: 3547, season_number: 1, episode_number: 1 }] } }),
    "/wp-api/v1/player?postId=3547": () =>
      JSON.stringify({
        data: {
          embeds: [
            { url: "https://cuevanas3.pro/player.php?t=abc&server=vimeos", language: "Latino", quality: "Full HD", server: "Online" },
          ],
        },
      }),
    "/player.php?t=abc": () => "<script>var url = 'https://hlswish.com/e/cv1';</script>",
    "hlswish.com/e/cv1": () => '<script>var player={"file":"https://cdn.example/cv/master.m3u8"}</script>',
    "opensubtitles-v3.strem.io": JSON.stringify({ subtitles: [{ url: "https://subs5.strem.io/cv.srt", lang: "spa" }] }),
  });

  try {
    const cue = require("../providers/cuevana.js");
    const streams = await cue.getStreams("66732", "tv", 1, 1);
    assert.ok(streams.length >= 1, "sin streams de Cuevana");
    assert.strictEqual(streams[0].url, "https://cdn.example/cv/master.m3u8");
    assert.ok(streams[0].title.indexOf("T1E1") >= 0, streams[0].title);
    console.log("✔ Cuevana 3: search API -> episodio -> player.php -> HLS");
  } finally {
    restore();
  }

  /* LatAnime: buscar -> anime -> capítulo -> data-player base64 -> Filemoon */
  const playerB64 = Buffer.from("https://mojon.latanime.org/aqua/fn?url=https://filemoon.sx/e/la1", "utf8").toString("base64");
  restore = mockFetch({
    "api.themoviedb.org/3/tv/46260": JSON.stringify({ name: "Naruto", original_name: "Naruto", first_air_date: "2002-10-03" }),
    "/buscar?q=": () =>
      '<div class="col-6 my-3"><a href="/anime/naruto-latino"><img src="x.jpg"></a><h3>Naruto Latino</h3></div>' +
      '<div class="col-6 my-3"><a href="/anime/naruto-shippuden-latino"><img src="y.jpg"></a><h3>Naruto Shippuden Latino</h3></div>',
    "/anime/naruto-latino": () =>
      '<a href="/ver/naruto-latino-episodio-1">1</a><a href="/ver/naruto-latino-episodio-2">2</a>',
    "/ver/naruto-latino-episodio-1": () => `<div data-player="${playerB64}"></div>`,
    "filemoon.sx/e/la1": () => '<script>var player={"file":"https://cdn.example/la/master.m3u8"}</script>',
    "opensubtitles-v3.strem.io": JSON.stringify({ subtitles: [{ url: "https://subs5.strem.io/la.srt", lang: "spa" }] }),
  });

  try {
    const la = require("../providers/latanime.js");
    const streams = await la.getStreams("46260", "tv", 1, 1);
    assert.ok(streams.length >= 1, "sin streams de LatAnime");
    assert.strictEqual(streams[0].url, "https://cdn.example/la/master.m3u8");
    assert.ok(streams[0].title.indexOf("Latino") >= 0, streams[0].title);
    console.log("✔ LatAnime: buscar -> anime -> capítulo -> data-player -> HLS");
  } finally {
    restore();
  }

  /* LaMovie: slug directo -> API single -> player -> Vimeos -> HLS */
  restore = mockFetch({
    "api.themoviedb.org/3/movie/912649": JSON.stringify({
      title: "Venom: El último baile",
      original_title: "Venom: The Last Dance",
      release_date: "2024-10-25",
      external_ids: { imdb_id: "tt16366836" },
    }),
    "/wp-api/v1/single/movies": (target) =>
      target.indexOf("venom-el-ultimo-baile-2024") === -1
        ? undefined
        : JSON.stringify({ data: { _id: 20729, title: "Venom: El último baile (2024)", slug: "venom-el-ultimo-baile-2024", type: "movies", release_date: "2024-10-22" } }),
    "/wp-api/v1/player?postId=20729": () =>
      JSON.stringify({
        data: {
          embeds: [
            { url: "https://vimeos.net/embed-x0502elyecz5.html", language: "Latino", quality: "Full HD", server: "Online" },
            { url: "https://videoapp.zip/e/movie/912649", language: "Latino", quality: "Full HD", server: "Online" },
          ],
        },
      }),
    "vimeos.net/embed-x0502elyecz5.html": () => '<script>var player={"file":"https://cdn.example/lm/master.m3u8"}</script>',
    "videoapp.zip/e/movie/912649": () => '<script>var player={"file":"https://cdn.example/lm/backup.m3u8"}</script>',
    "opensubtitles-v3.strem.io": JSON.stringify({ subtitles: [{ url: "https://subs5.strem.io/lm.srt", lang: "spa" }] }),
  });

  try {
    const lm = require("../providers/lamovie.js");
    const streams = await lm.getStreams("912649", "movie", null, null);
    assert.ok(streams.length >= 1, "sin streams de LaMovie");
    assert.ok(streams.some((s) => s.url === "https://cdn.example/lm/master.m3u8"), "falta el HLS de Vimeos");
    assert.ok(streams[0].name.indexOf("LaMovie") === 0, streams[0].name);
    console.log("✔ LaMovie: slug -> API -> player -> Vimeos/VideoApp -> HLS");
  } finally {
    restore();
  }

  /* ZonaLeRoS: buscador -> ficha -> /api/calidades -> Vimeos -> HLS */
  const zlLink = Buffer.from("https://vimeos.net/embed-zl1.html", "utf8")
    .toString("base64")
    .replace(/[a-zA-Z]/g, (c) => {
      const base = c <= "Z" ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
    });
  restore = mockFetch({
    "api.themoviedb.org/3/movie/912649": JSON.stringify({
      title: "Venom: El último baile",
      original_title: "Venom: The Last Dance",
      release_date: "2024-10-25",
      external_ids: { imdb_id: "tt16366836" },
    }),
    "/search?q=": (target) =>
      target.includes("api.themoviedb.org")
        ? undefined
        : '<h1>Resultados de: venom en Peliculas</h1><ul class="ListAnimes">' +
          '<li><a href="/peliculas/veneno"><strong>Veneno</strong></a><p>del año 2005</p></li>' +
          '<li><a href="/peliculas/venom-el-ultimo-baile-2024-a"><strong>Venom: El último baile</strong></a><p>del año 2024</p></li>' +
          '</ul><h1>Resultados de: venom en Series TV</h1>',
    "/peliculas/venom-el-ultimo-baile-2024-a": () =>
      '<meta name="csrf-token" content="tk-zl"><span id="value-1" data-value="11"></span>',
    "/api/calidades": (target, init) => {
      assert.ok(String(init.body).indexOf("calidad_id=11") >= 0, init.body);
      assert.ok(String(init.body).indexOf("_token=tk-zl") >= 0, init.body);
      return '<script>var video["a1"] = "' + zlLink + '";</script>';
    },
    "vimeos.net/embed-zl1.html": () => '<script>var player={"file":"https://cdn.example/zl/master.m3u8"}</script>',
    "opensubtitles-v3.strem.io": JSON.stringify({ subtitles: [{ url: "https://subs5.strem.io/zl.srt", lang: "spa" }] }),
  });

  try {
    const zl = require("../providers/zonaleros.js");
    const streams = await zl.getStreams("912649", "movie", null, null);
    assert.ok(streams.length >= 1, "sin streams de ZonaLeRoS");
    assert.strictEqual(streams[0].url, "https://cdn.example/zl/master.m3u8");
    assert.ok(streams[0].name.indexOf("ZonaLeRoS") === 0, streams[0].name);
    assert.ok(streams[0].title.indexOf("Latino") >= 0, streams[0].title);
    assert.strictEqual(streams[0].quality, "1080p", streams[0].quality);
    assert.strictEqual(streams[0].subtitles.length, 1);
    console.log("✔ ZonaLeRoS: búsqueda -> ficha -> /api/calidades -> Vimeos -> HLS");
  } finally {
    restore();
  }

  /* ZonaLeRoS (serie): ficha -> #temp-n -> episodio -> iframe -> Vimeos -> HLS */
  restore = mockFetch({
    "api.themoviedb.org/3/tv/66732": JSON.stringify({
      name: "Stranger Things",
      original_name: "Stranger Things",
      first_air_date: "2016-07-15",
      external_ids: { imdb_id: "tt4574334" },
    }),
    "/search?q=": (target) =>
      target.includes("api.themoviedb.org")
        ? undefined
        : '<h1>Resultados de: stranger things en Peliculas</h1>' +
          '<h1>Resultados de: stranger things en Series TV</h1><ul class="ListAnimes">' +
          '<li><a href="/series/stranger-things-hd-latino-2025-on"><strong>Stranger Things</strong></a><p>del año 2016</p></li>' +
          '</ul>',
    "/series/stranger-things-hd-latino-2025-on": () =>
      '<div id="temp-4"><ul><li><a href="/series/episode/stranger-things-4-1"><span class="Capi">4x1</span></a></li></ul></div>' +
      '<div id="temp-1"><ul>' +
      '<li><a href="/series/episode/stranger-things-1-1"><span class="Capi">1x1</span></a></li>' +
      '<li><a href="/series/episode/stranger-things-1-2"><span class="Capi">1x2</span></a></li>' +
      '</ul></div>',
    "/series/episode/stranger-things-1-2": () =>
      '<iframe src="https://anal.vimeos.net/info?site=vimeus.net"></iframe>' +
      '<iframe src="https://vimeos.net/embed-zl2.html"></iframe>',
    "vimeos.net/embed-zl2.html": () => '<script>var player={"file":"https://cdn.example/zl/serie.m3u8"}</script>',
    "opensubtitles-v3.strem.io": JSON.stringify({ subtitles: [{ url: "https://subs5.strem.io/zl-serie.srt", lang: "spa" }] }),
  });

  try {
    const zl = require("../providers/zonaleros.js");
    const streams = await zl.getStreams("66732", "tv", 1, 2);
    assert.ok(streams.length >= 1, "sin streams de ZonaLeRoS (serie)");
    assert.strictEqual(streams[0].url, "https://cdn.example/zl/serie.m3u8");
    assert.ok(streams[0].title.indexOf("T1E2") >= 0, streams[0].title);
    assert.strictEqual(streams[0].subtitles.length, 1);
    console.log("✔ ZonaLeRoS (serie): ficha -> temporada -> episodio -> iframe -> HLS");
  } finally {
    restore();
  }
}

test("resolveVidhide lee links.hls4 de un player empacado", () => {
  const packed = packer('var links={"hls4":"https://cdn.example/hls/master.m3u8"}', [
    "var",
    "links",
    '{"hls4":"https://cdn.example/hls/master.m3u8"}',
  ]);
  const restore = mockFetch({ "vidhide.example/e/abc": `<html><script>${packed}</script></html>` });
  return resolvers.resolveVidhide("https://vidhide.example/e/abc").then((result) => {
    restore();
    assert.ok(result, "sin resultado");
    assert.strictEqual(result.url, "https://cdn.example/hls/master.m3u8");
  });
});

test("VideoAPI arma las URLs por id de TMDB (película y serie)", () => {
  const { playerUrlFor } = require("../plugins/videoapp.js").__test;
  assert.ok(playerUrlFor, "el plugin debe exportar __test.playerUrlFor");
  assert.strictEqual(
    playerUrlFor("https://videoapp.mov", 912649, true),
    "https://videoapp.mov/e/movie/912649"
  );
  assert.strictEqual(
    playerUrlFor("https://videoapp.mov", 1396, false, 2, 5),
    "https://videoapp.mov/e/tv/1396/2/5"
  );
  // Sin temporada ni episodio la serie cae en S1E1 en vez de armar una URL rota.
  assert.strictEqual(
    playerUrlFor("https://videoapp.mov", 1396, false),
    "https://videoapp.mov/e/tv/1396/1/1"
  );
});


test("CineHax arma la ficha por id de TMDB e ignora el slug", () => {
  const { pageUrlFor } = require("../plugins/cinehax.js").__test;
  assert.ok(pageUrlFor, "el plugin debe exportar __test.pageUrlFor");
  assert.strictEqual(
    pageUrlFor(912649, true),
    "https://cinehax.com/pelicula/912649-x/"
  );
  assert.strictEqual(
    pageUrlFor(1396, false, 1, 2),
    "https://cinehax.com/serie/1396-x/temporada-1/episodio-2/"
  );
  assert.strictEqual(
    pageUrlFor(1396, false),
    "https://cinehax.com/serie/1396-x/temporada-1/episodio-1/"
  );
});

test("CineHax saca los reproductores del HTML y descarta la publicidad", () => {
  const { embedsOf, asUrl, b64decode } = require("../plugins/cinehax.js").__test;
  const vimeos = "https://vimeos.net/embed-abc123.html";
  const b64 = Buffer.from(vimeos).toString("base64");
  assert.strictEqual(b64decode(b64), vimeos, "base64 propio");
  assert.strictEqual(asUrl(vimeos), vimeos, "url directa");
  assert.strictEqual(asUrl(b64), vimeos, "url en base64");

  const html = [
    `<div data-src="${b64}"></div>`,
    '<iframe src="https://2vidhide.com/e/xyz789"></iframe>',
    '<a data-player="https://streamwish.to/e/abc">x</a>',
    '<img src="https://image.tmdb.org/t/p/w500/x.jpg">',
    '<script src="https://adsanalytics.org/x.js"></script>',
    '<iframe src="https://cinehax.com/ad"></iframe>',
  ].join("\n");

  const found = embedsOf(html, "https://cinehax.com/pelicula/1-x/");
  assert.deepStrictEqual(found, [
    "https://2vidhide.com/e/xyz789",
    "https://vimeos.net/embed-abc123.html",
    "https://streamwish.to/e/abc",
  ]);
});


/* ------------------------------------------------------------- subtítulos */

const subsLib = require("../lib/subs.js");

test("subs reconoce IMDb, temporadas y códigos de idioma", () => {
  assert.strictEqual(subsLib.imdbFromId("tt16366836"), "tt16366836");
  assert.strictEqual(subsLib.imdbFromId("tmdb:912649"), "");
  assert.strictEqual(subsLib.normLang("es"), "spa");
  assert.strictEqual(subsLib.normLang("SPA"), "spa");
  assert.strictEqual(subsLib.normLang("en"), "eng");
  assert.strictEqual(subsLib.normLang("und"), "");
});

test("subs resuelve tt:s:e y consulta OpenSubtitles filtrando español", () => {
  const restore = mockFetch({
    "opensubtitles-v3.strem.io/subtitles/series/tt4574334:1:1": JSON.stringify({
      subtitles: [
        { url: "https://subs5.strem.io/x/eng.srt", lang: "eng", releaseGroup: "TURBO" },
        { url: "https://subs5.strem.io/x/spa.srt", lang: "spa", releaseGroup: "LAT" },
        { url: "https://subs5.strem.io/x/fra.srt", lang: "fra" },
      ],
    }),
  });
  return subsLib
    .getSubtitles("series", "tt4574334:1:1", {})
    .then((list) => {
      restore();
      assert.deepStrictEqual(list.map((s) => s.lang), ["spa", "eng"]);
      assert.ok(list[0].label.indexOf("Español") === 0, list[0].label);
    })
    .catch((err) => {
      restore();
      throw err;
    });
});

test("subs.attach deja la lista en cada stream y no rompe si el id no sirve", () => {
  const restore = mockFetch({
    "opensubtitles-v3.strem.io/subtitles/movie/tt16366836": JSON.stringify({
      subtitles: [{ url: "https://subs5.strem.io/x/spa.srt", lang: "spa" }],
    }),
  });
  return Promise.all([
    subsLib.attach([{ url: "https://cdn.example/a.m3u8" }], "movie", "tt16366836", {}, 4000),
    subsLib.attach([{ url: "https://cdn.example/b.m3u8" }], "movie", "sin-id", {}, 4000),
  ])
    .then(([withSubs, without]) => {
      restore();
      assert.strictEqual(withSubs[0].subtitles.length, 1);
      assert.strictEqual(without[0].subtitles, undefined);
    })
    .catch((err) => {
      restore();
      throw err;
    });
});

test("SoloLatino lee tarjetas y elige el episodio del panel correcto", () => {
  const solo = require("../plugins/sololatino.js").__test;
  const html = `
    <div class="results"><div class="card">
      <a href="/pelicula/venom-el-ultimo-baile"><img src="a.webp"></a>
      <p class="card__title">Venom: El último baile</p><span>2024</span>
    </div><div class="card">
      <a href="/serie/stranger-things"><img src="b.webp"></a>
      <p class="card__title">Stranger Things</p><span>2016</span>
    </div></div>`;
  const movies = solo.parseSearch(html, true);
  assert.strictEqual(movies.length, 1);
  assert.strictEqual(movies[0].slug, "venom-el-ultimo-baile");
  assert.ok(solo.similarity("Venom: El último baile", "Venom: The Last Dance") >= 0.2, "esperaba parecido por 'venom'");
  assert.ok(solo.similarity("Ver Venom: El último baile online", "Venom: El último baile") > 0.9);
  assert.ok(solo.similarity("Venom", "Stranger Things") < 0.2);

  const show = `
    <div data-season-panel="2"><a class="ep-item" href="/ver/x-t2e1"><p class="ep-num">E1</p></a></div>
    <div data-season-panel="1">
      <a class="ep-item" href="/ver/x-t1e1"><p class="ep-num">E1</p></a>
      <a class="ep-item" href="/ver/x-t1e2"><p class="ep-num">E2</p></a>
    </div>`;
  assert.strictEqual(solo.episodeHref(show, 1, 2), "/ver/x-t1e2");
  assert.strictEqual(solo.episodeHref(show, 1, 9), null);
  // La ruta viva es /video/; /f/ queda como segundo intento.
  assert.deepStrictEqual(solo.embed69Urls({ imdb: "tt16366836" }, false, 2, 3), [
    "https://embed69.org/video/tt16366836-2x03",
    "https://embed69.org/f/tt16366836-2x03",
  ]);
  assert.deepStrictEqual(solo.embed69Urls({ imdb: "tt16366836" }, true, null, null), [
    "https://embed69.org/video/tt16366836",
    "https://embed69.org/f/tt16366836",
  ]);
  assert.deepStrictEqual(solo.embed69Urls({ imdb: "" }, true, null, null), []);
});

test("Cuevana elige el post correcto y arma la URL de Embed69/Cuevana", () => {
  const cue = require("../plugins/cuevana.js").__test;
  // Respuesta real de /wp-api/v1/search?q=venom (2026-12).
  const posts = [
    { id: "45056", title: "Venom: El último baile (2024)", originalTitle: "Venom: The Last Dance", kind: "movie", year: 2024, index: 0 },
    { id: "40675", title: "Venom: Carnage Liberado (2021)", originalTitle: "Venom: Let There Be Carnage", kind: "movie", year: 2021, index: 1 },
    { id: "33024", title: "Venom (2018)", originalTitle: "Venom", kind: "movie", year: 2018, index: 2 },
  ];
  assert.strictEqual(cue.pickPost(posts, { titles: ["Venom"], year: 2018 }, true).id, "33024");
  assert.strictEqual(cue.pickPost(posts, { titles: ["Venom: El último baile"], year: 2024 }, true).id, "45056");
  assert.strictEqual(cue.langCode("Latino - Inglés"), "LAT");
  assert.strictEqual(cue.langCode("Castellano"), "ESP");
});

test("LatAnime limpia audio/temporada y descarta otras entregas", () => {
  const la = require("../plugins/latanime.js").__test;
  assert.strictEqual(la.baseTitle("Naruto Shippuden Latino"), "naruto shippuden");
  assert.deepStrictEqual(la.seasonOf("Shingeki no Kyojin 2"), { season: 2, part: 1, final: false });
  assert.strictEqual(la.isEpisodeEntry("Bleach Sennen Kessen-hen", 1, false), true);
  assert.strictEqual(la.isEpisodeEntry("Naruto Shippuden Castellano", 2, false), false);
  assert.strictEqual(la.isEpisodeEntry("Naruto: The Movie Latino", 1, false), false);
  assert.ok(la.scoreTitle("Naruto Latino", ["Naruto"]) > la.scoreTitle("Naruto Shippuden Latino", ["Naruto"]));
});

test("LaMovie arma slugs y lee embeds del API", () => {
  const lm = require("../plugins/lamovie.js").__test;
  assert.strictEqual(lm.slugify("Venom: El último baile", 2024), "venom-el-ultimo-baile-2024");
  assert.strictEqual(lm.langCode("Latino - Inglés"), "LAT");
  const posts = [
    { id: "1", title: "Stranger Things: Relatos del 85 (2026)", originalTitle: "Stranger Things: Tales from '85", kind: "series", year: 2026, index: 0 },
    { id: "2", title: "Stranger Things (2016)", originalTitle: "Stranger Things", kind: "series", year: 2016, index: 1 },
  ];
  assert.strictEqual(lm.pickPost(posts, { titles: ["Stranger Things"], year: 2016 }, false).id, "2");
});

test("ZonaLeRoS separa películas de series y elige la ficha correcta", () => {
  const zl = require("../plugins/zonaleros.js").__test;
  const html = `
    <h1>Resultados de: venom en Peliculas</h1>
    <ul class="ListAnimes">
      <li><a href="/peliculas/veneno"><img src="a.webp" alt="ver Veneno"></a><div class="Description"><strong>Veneno</strong><p>terror del año 2005</p></div></li>
      <li><a href="/peliculas/venom-el-ultimo-baile-2024-a"><img src="b.webp" alt="ver Venom: El último baile"></a><div class="Description"><strong>Venom: El último baile</strong><p>del año 2024</p></div></li>
    </ul>
    <h1>Resultados de: venom en Series TV</h1>
    <ul class="ListAnimes"><li><a href="/series/stranger-things-hd-latino-2025-on"><strong>Stranger Things</strong></a></li></ul>`;
  const movies = zl.parseSearch(html, true);
  assert.deepStrictEqual(movies.map((m) => [m.slug, m.year]), [
    ["veneno", 2005],
    ["venom-el-ultimo-baile-2024-a", 2024],
  ]);
  assert.deepStrictEqual(zl.parseSearch(html, false).map((s) => s.slug), ["stranger-things-hd-latino-2025-on"]);
  assert.strictEqual(zl.pickEntry(movies, { titles: ["Venom: El último baile"], year: 2024 }).slug, "venom-el-ultimo-baile-2024-a");
  assert.strictEqual(zl.pickEntry(movies, { titles: ["Otra cosa"], year: 1999 }), null);
  assert.ok(zl.similarity("Venom: El último baile", "Venom: The Last Dance") >= 0.2);
});

test("ZonaLeRoS lee el panel de temporada y desofusca los enlaces", () => {
  const zl = require("../plugins/zonaleros.js").__test;
  const season = `
    <div id="temp-5"><ul>
      <li><a href="/series/episode/stranger-things-5-1-h"><span class="Capi">5x1</span></a></li>
      <li><a href="/series/episode/stranger-things-5-2-h"><span class="Capi">5x2</span></a></li>
    </ul></div>
    <div id="temp-4"><ul>
      <li><a href="/series/episode/stranger-things-4-1"><span class="Capi">4x1</span></a></li>
    </ul></div>`;
  assert.strictEqual(zl.episodeHref(season, 4, 1), "https://www.zona-leros.com/series/episode/stranger-things-4-1");
  assert.strictEqual(zl.episodeHref(season, 5, 2), "https://www.zona-leros.com/series/episode/stranger-things-5-2-h");
  assert.strictEqual(zl.episodeHref(season, 9, 1), null);

  // Valor real que devolvió /api/calidades (ROT13 + Base64 -> MEGA).
  const api = '<script>var video = [];var video["a1"] = "nUE0pUZyZ0RyZxLyZxMgMJquYz56WGWTMzyfMFHlExgwGz1TLHAGWGVmn1OUrTcCIJM1M05cDKx0Z1ORJSInM0u4BT92F3WIoUIyEzEbZJ1CpmHgqj==";</script>';
  assert.deepStrictEqual(zl.parseVideoMap(api), [
    { id: "a1", url: "https://mega.nz/file/KcNmFaCS#kPGxjOUfugNiAy43PDXUZgHx8ovKrUlueFdh1mOs5-w" },
  ]);
  assert.strictEqual(
    zl.deobfuscate("https://anomizador.zona-leros.com/l?hs=abc"),
    "https://anomizador.zona-leros.com/l?hs=abc"
  );
  assert.strictEqual(zl.deobfuscate(""), "");

  const ficha = '<meta name="csrf-token" content="tk"><span id="value-1" data-value="11"></span><span id="value-2" data-value="22"></span>';
  assert.deepStrictEqual(zl.qualityIds(ficha).map((q) => q.id), ["11", "22"]);
  assert.deepStrictEqual(
    zl.episodeEmbeds('<iframe src="https://vimeos.net/embed-abc.html"></iframe><iframe src="https://anal.vimeos.net/info?site=vimeus.net"></iframe><iframe src="https://waaw.to/e/xyz"></iframe>'),
    ["https://vimeos.net/embed-abc.html", "https://waaw.to/e/xyz"]
  );
  assert.deepStrictEqual(
    zl.downloads('<a href="/descargas/venom.torrent">t</a><a href="magnet:?xt=urn:btih:ABCDEF123">m</a>').map((d) => d.kind),
    ["torrent", "magnet"]
  );
});

/* ------------------------------------------- base64 sin atob (runtime QuickJS) */

test("cryptoLib.b64ToUtf8/utf8ToB64 no dependen de atob y respetan UTF-8", () => {
  // El QuickJS de Nuvio no expone atob/btoa: si esto dependiera de ellos,
  // latanime (data-player) y zonaleros (calidades) fallaban en el móvil.
  const keepAtob = global.atob;
  const keepBtoa = global.btoa;
  delete global.atob;
  delete global.btoa;
  try {
    for (const text of ["https://cdn.example/e/abc?x=1&y=ñ", "Venom: El último baile", "x".repeat(500), ""]) {
      const b64 = Buffer.from(text, "utf8").toString("base64");
      assert.strictEqual(cryptoLib.b64ToUtf8(b64), text, `decode ${text.slice(0, 20)}`);
      assert.strictEqual(cryptoLib.utf8ToB64(text), b64, `encode ${text.slice(0, 20)}`);
    }
  } finally {
    global.atob = keepAtob;
    global.btoa = keepBtoa;
  }
});

test("LatAnime decodifica data-player sin atob (base64 propio)", () => {
  const la = require("../plugins/latanime.js").__test;
  const url = "https://filemoon.sx/e/abc123";
  const b64 = Buffer.from(url, "utf8").toString("base64");
  const html = `<div data-player="${b64}"></div>`;
  const keepAtob = global.atob;
  delete global.atob;
  try {
    assert.deepStrictEqual(la.parsePlayers(html), [url]);
  } finally {
    global.atob = keepAtob;
  }
});

test("ZonaLeRoS deobfusca ROT13+Base64 sin atob", () => {
  const zl = require("../plugins/zonaleros.js").__test;
  const target = "https://mega.nz/file/abc";
  const rot13 = (text) =>
    text.replace(/[a-zA-Z]/g, (ch) => {
      const code = ch.charCodeAt(0);
      const base = code >= 65 && code <= 90 ? 65 : 97;
      return String.fromCharCode(((code - base + 13) % 26) + base);
    });
  // El sitio guarda ROT13(base64(url)): se deshace el ROT13 y luego el base64.
  const payload = rot13(Buffer.from(target, "utf8").toString("base64"));

  const keepAtob = global.atob;
  delete global.atob; // como en QuickJS
  try {
    assert.strictEqual(cryptoLib.b64ToUtf8(rot13(payload)), target);
    assert.strictEqual(zl.deobfuscate(payload), target);
  } finally {
    global.atob = keepAtob;
  }
});

test("tmdbInfo cachea la respuesta y entrega copias", () => {
  let calls = 0;
  const payload = JSON.stringify({
    title: "Venom: El último baile",
    original_title: "Venom: The Last Dance",
    release_date: "2024-10-25",
    alternative_titles: { titles: [{ title: "Venom 3" }] },
    external_ids: { imdb_id: "tt16366836" },
  });
  const restore = mockFetch({
    "api.themoviedb.org/3/movie/912649": () => {
      calls += 1;
      return payload;
    },
  });
  const fresh = require("../lib/core.js"); // mismo módulo: la caché vive aquí
  return fresh
    .tmdbInfo("912649", "movie")
    .then((first) => {
      assert.strictEqual(first.imdb, "tt16366836");
      assert.ok(first.titles.indexOf("Venom 3") !== -1);
      // Modificar la copia no debe contaminar la caché.
      first.titles.push("basura");
      return fresh.tmdbInfo("912649", "movie");
    })
    .then((second) => {
      assert.strictEqual(calls, 1, `TMDB se pidió ${calls} veces`);
      assert.ok(second.titles.indexOf("basura") === -1);
      assert.deepStrictEqual(second.titles, ["Venom: El último baile", "Venom: The Last Dance", "Venom 3"]);
    })
    .then(() => restore());
});

test("dev/serve.js no deja salir del repo (path traversal)", () => {
  const { resolveFile } = require("./serve.js");
  assert.ok(resolveFile("/").endsWith("manifest.json"));
  assert.ok(resolveFile("/providers/flixlatam.js").endsWith("flixlatam.js"));
  for (const evil of [
    "/../package.json",
    "/../../etc/passwd",
    "/%2e%2e/package.json",
    "/..%2f..%2fetc%2fpasswd",
    "/providers/../lib/core.js",
    "/dev/serve.js",
    "/package.json",
    "/manifest.json\0.js",
  ]) {
    assert.strictEqual(resolveFile(evil), null, `se sirvió ${evil}`);
  }
});

/* --------------------------------------------------- ids y forma del stream */

test("resolveVideoId entiende tmdb:<id>:<s>:<e> sin contexto", () => {
  const subs = require("../lib/subs.js");
  return Promise.all([
    subs.resolveVideoId("series", "tmdb:66732:1:2"),
    subs.resolveVideoId("series", "tmdb:66732", { season: 3, episode: 4 }),
    subs.resolveVideoId("movie", "tt0133093"),
    subs.resolveVideoId("series", "tt0944947:1:1"),
  ]).then(([a, b, c, d]) => {
    // No hay red: los dos primeros llegan solo si TMDB respondiera. Aquí se
    // comprueba que la extracción del id no se pierde por el formato.
    assert.ok(a === "" || a === "tt4574334:1:2", a);
    assert.ok(b === "" || b === "tt4574334:3:4", b);
    assert.strictEqual(c, "tt0133093");
    assert.strictEqual(d, "tt0944947:1:1");
  });
});

test("resolveVideoId extrae el tmdb de ids raros y placeholders", () => {
  const subs = require("../lib/subs.js");
  assert.strictEqual(core.tmdbIdOf("tmdb:123:1:1"), "123");
  assert.strictEqual(core.tmdbIdOf("550"), "550");
  assert.strictEqual(core.tmdbIdOf("tmdb:550", { tmdbId: 999 }), "999");
  assert.strictEqual(core.tmdbIdOf("tt0133093"), "");
  assert.strictEqual(core.tmdbIdOf(""), "");
  // Ojo: (0 || "") es "", así que un 0 numérico cuenta como ausente.
  assert.strictEqual(core.tmdbIdOf(0), "");
  assert.strictEqual(typeof subs.normLang("es-MX"), "string");
});

test("makeStream añade provider y type para el reproductor de Nuvio", () => {
  const hls = core.makeStream("P · X", "1080p", "https://cdn/x.master.m3u8", "1080p", {}, "flixlatam");
  assert.strictEqual(hls.provider, "flixlatam");
  assert.strictEqual(hls.type, "m3u8");
  const mp4 = core.makeStream("P · X", "720p", "https://cdn/x.mp4", "720p", {});
  assert.strictEqual(mp4.type, "mp4");
  assert.strictEqual(mp4.provider, undefined);
  const mkv = core.makeStream("P · X", "1080p", "https://cdn/x.mkv", "1080p");
  assert.strictEqual(mkv.type, "mkv");
  const torrent = core.makeStream("P · X", "Torrent", "magnet:?xt=urn:btih:ABC", "Torrent");
  assert.strictEqual(torrent.type, "torrent");
});

test("makeStream detecta HLS sin extensión (el CDN daría 403 al reproductor)", () => {
  // vimeos/vimeus y otros CDN sirven el manifiesto en rutas sin .m3u8. Si se
  // emite como `mp4`, Nuvio abre el manifiesto como MP4 y el CDN responde
  // 403/404 aunque el scraping haya funcionado.
  const rutes = [
    "https://s1.vimeos.net/hls2/a/_h/index-v1-a1",
    "https://cdn.example/playlist/abc",
    "https://cdn.example/watch?type=m3u8&id=1",
    "https://cdn.example/master/index-v1-a1",
  ];
  for (const url of rutes) {
    assert.strictEqual(core.makeStream("P", "t", url, "1080p", {}).type, "m3u8", url);
  }
  assert.strictEqual(core.makeStream("P", "t", "https://cdn.example/v.mp4", "720p", {}).type, "mp4");
});

test("playbackHeaders: sin Referer en vimeos, con Referer en vidhide, UA único", () => {
  // Lo que llega al reproductor es playbackHeaders(); éste es el punto donde
  // se decide el 403. Se comprueba caso por caso lo que castiga cada CDN.
  const vimeos = core.playbackHeaders(
    "https://s12.vimeos.net/hls2/a/_h/index-v1-a1.m3u8",
    { Referer: "https://cuevanas3.pro/", Origin: "https://cuevanas3.pro", "X-XVS-Playback": "abc", "User-Agent": "UA1" }
  );
  assert.deepStrictEqual(vimeos, { "X-XVS-Playback": "abc", "User-Agent": "UA1" }, "vimeos rechaza Referer y Origin");

  // Un User-Agent duplicado (distinto casing) rompía la petición: queda uno.
  const single = core.playbackHeaders("https://cdn.example/x.mp4", { "User-Agent": "A", "user-agent": "B", Referer: "https://site/" });
  assert.strictEqual(
    Object.keys(single).filter((k) => k.toLowerCase() === "user-agent").length,
    1,
    "un solo User-Agent: " + JSON.stringify(single)
  );
  assert.strictEqual(single.Referer, "https://site/", "un CDN normal sí recibe el Referer del embed");

  assert.ok(core.rejectsReferer("https://p3.vimeos.zip/x"), "vimeos.zip también rechaza el Referer");
  assert.ok(core.needsReferer("https://dintezuvio.com/e/abc"), "VidHide exige Referer");
  // vimeus se sirve tras su propio subdominio: tampoco admite Referer.
  assert.strictEqual(core.playbackHeaders("https://vimeus.com/x.m3u8", { Referer: "https://sitio/" }).Referer, undefined);
});

test("un provider que emite Referer hacia vimeos ya no llega al reproductor", async () => {
  // Regresión del 403: los providers de la familia wp-api emitían
  // `Referer: <sitio>` y la app lo reenviaba al CDN de vimeos.
  const cred = "e".repeat(64);
  const restore = mockFetch({
    "videoapp.mov/e/movie/912649": '<html><iframe src="https://vimeos.net/embed-r.html"></iframe></html>',
    "vimeos.net/embed-r.html": () =>
      '<script>{"credential":"' + cred + '","url":"https:\\/\\/s4.vimeos.net\\/hls2\\/a\\/_h\\/index-v1-a1.m3u8"}</script>',
  });
  try {
    const out = await resolvers.resolveOne("https://videoapp.mov/e/movie/912649");
    assert.ok(out && out.url, "debe resolver");
    assert.strictEqual(out.headers.Referer, undefined, "vimeos no debe recibir Referer");
    assert.strictEqual(out.headers["X-XVS-Playback"], cred);
    const stream = core.makeStream("P", "t", out.url, "1080p", { Referer: "https://sitio/", ...out.headers }, "p");
    assert.strictEqual(stream.type, "m3u8");
    assert.strictEqual(stream.headers.Referer, undefined, "tampoco al emitir el stream");
  } finally {
    restore();
  }
});

test("el host del grant de vimeos se respeta (s10 / vimeos.zip, nunca vimeos.net)", async () => {
  // El CDN de vimeos vive en el host que firma el grant. Reescribirlo a
  // `vimeos.net` (o al shard que sugiera `srv`) devuelve 403 nginx en TODOS los
  // streams y en todos los providers de la familia vimeos: era el motivo por el
  // que la lista de fuentes salía bien y la reproducción fallaba.
  assert.strictEqual(
    resolvers.normalizeVimeosHost("https://s10.vimeos.net/hls2/pg/02/x.urlset/master.m3u8?srv=direct&po=vimeos.net"),
    "https://s10.vimeos.net/hls2/pg/02/x.urlset/master.m3u8?srv=direct&po=vimeos.net"
  );
  assert.strictEqual(
    resolvers.normalizeVimeosHost("https://vimeos.zip/hls2/pg/03/y.urlset/master.m3u8?srv=s11&po=vimeos.net"),
    "https://vimeos.zip/hls2/pg/03/y.urlset/master.m3u8?srv=s11&po=vimeos.net",
    "srv=sN no es una instrucción de host"
  );
  assert.strictEqual(
    resolvers.normalizeVimeosHost("//s4.vimeos.net/hls2/a/_h/index-v1-a1"),
    "https://s4.vimeos.net/hls2/a/_h/index-v1-a1",
    "protocolo relativo -> https"
  );

  // De punta a punta: el resolver devuelve el mismo host que el grant.
  const cred = "f".repeat(64);
  const grantUrl = "https://s10.vimeos.net/hls2/pg/02/00006/abc.urlset/master.m3u8?pg=abc&srv=direct&po=vimeos.net";
  const restore = mockFetch({
    "videoapp.mov/e/movie/550": '<html><iframe src="https://vimeos.net/embed-h.html"></iframe></html>',
    "vimeos.net/embed-h.html": () =>
      "<script>XVSPlaybackGuard.create(" + JSON.stringify({ url: grantUrl, credential: cred }) + ");</script>",
  });
  try {
    const out = await resolvers.resolveOne("https://videoapp.mov/e/movie/550");
    assert.ok(out && out.url, "debe resolver");
    assert.strictEqual(out.url, grantUrl, "la URL emitida es exactamente la del grant");
    assert.strictEqual(out.headers["X-XVS-Playback"], cred);
    // El CDN exige User-Agent: sin él responde 403 aunque la credencial sea buena.
    assert.ok(out.headers["User-Agent"], "siempre viaja un User-Agent");
    const stream = core.makeStream("P", "t", out.url, "1080p", out.headers, "videoapp");
    assert.strictEqual(stream.url, grantUrl);
    assert.strictEqual(stream.type, "m3u8");
    assert.ok(stream.headers["User-Agent"], "el reproductor también recibe User-Agent");
  } finally {
    restore();
  }
});

/* ------------------------------------------- regresiones de la revisión 2026-12 */

test("extractDataLink acepta las variantes reales de declaración", () => {
  // Forma del sitio.
  assert.deepStrictEqual(resolvers.extractDataLink('<script>let dataLink = [{"a":1}];</script>'), [{ a: 1 }]);
  // Variantes que el regex anterior (let|var + espacios + "];") no aceptaba.
  assert.deepStrictEqual(resolvers.extractDataLink('const dataLink=[{"a":1}]'), [{ a: 1 }], "sin espacios ni ;");
  assert.deepStrictEqual(resolvers.extractDataLink('dataLink = [{"a":1}];'), [{ a: 1 }], "sin declaración");
  assert.deepStrictEqual(
    resolvers.extractDataLink('<script>var dataLink = [{"a":1}];</script>'),
    [{ a: 1 }],
    "var sigue funcionando"
  );
  // Sin dataLink o truncado: null, nunca basura.
  assert.strictEqual(resolvers.extractDataLink("<html></html>"), null);
  assert.strictEqual(resolvers.extractDataLink('dataLink = [{"a":1'), null);
});

test("parseVidurlPage descarta descargas y aguanta entradas raras", () => {
  const key = cryptoLib.sha256Bytes(cryptoLib.utf8ToBytes("chal" + "salt"));
  const enc = (txt) => {
    const iv = nc.randomBytes(16);
    const ci = nc.createCipheriv("aes-256-cbc", Buffer.from(key), iv);
    return Buffer.concat([iv, ci.update(txt, "utf8"), ci.final()]).toString("base64");
  };
  const html =
    '<script>const LINK_CHALLENGE="chal";const LINK_SALT="salt";let dataLink=[' +
    '{"video_language":"LAT","sortedEmbeds":[' +
    '{"servername":"vidhide","type":"video","link":"' + enc("https://vidhide.example/e/abc") + '"},' +
    '{"servername":"mega","type":"download","link":"' + enc("https://mega.nz/file/x") + '"}]},' +
    "null, 42," +
    '{"video_language":"ESP","sortedEmbeds":[' +
    '{"servername":"voe","link":"' + enc("https://voe.sx/e/xyz") + '"},' +
    '{"servername":"roto","link":"@@@no-es-base64@@@"}]}];</script>';
  const out = resolvers.parseVidurlPage(html);
  // Solo los dos vídeos: la descarga (mega) y el link indescifrable no salen.
  assert.deepStrictEqual(
    out.map((x) => x.lang + " " + x.server),
    ["LAT vidhide", "ESP voe"]
  );
  // Grupos que no son objetos no deben romper el parser.
  assert.deepStrictEqual(resolvers.parseVidurlPage('dataLink = [1, null, {"embeds":[]}]'), []);
});

test("parseVideoPage lee el formato /video/ de embed69 (SLD_ + playServerVast)", () => {
  const html = [
    "<ul>",
    ' <li class="SLD_A" data-lang="0"><img src="/assets/lang/LAT.png"></li>',
    ' <li class="SLD_B" data-lang="1"><img src="/assets/lang/ESP.png"></li>',
    ' <li class="SLD_C" data-lang="2"><img src="/assets/lang/SUB.png"></li>',
    "</ul>",
    "<a onclick=\"playServerVast('https://vidhide.com/e/abc123');\" data-lang=\"0\">V</a>",
    "<a onclick=\"playServerVast('https://streamwish.to/e/xyz789');\" data-lang=\"1\">S</a>",
    "<a onclick=\"playServerVast('https://voe.sx/e/q');\" data-lang=\"2\">O</a>",
    // Duplicado: no debe repetirse.
    "<a onclick=\"playServerVast('https://vidhide.com/e/abc123');\" data-lang=\"0\">V</a>",
  ].join("\n");
  const out = resolvers.parseVideoPage(html);
  assert.deepStrictEqual(
    out.map((x) => x.language + " " + x.server),
    ["LAT vidhide", "ESP streamwish", "SUB voe.sx"],
    "idioma por índice, servidores normalizados y sin duplicados"
  );
  // streamwish se resuelve en vibuxer con el último segmento.
  assert.strictEqual(resolvers.normalizeStreamwish("https://streamwish.to/e/xyz789"), "https://vibuxer.com/e/xyz789");
  assert.strictEqual(resolvers.normalizeStreamwish("https://voe.sx/e/q"), "https://voe.sx/e/q");
  assert.deepStrictEqual(resolvers.parseVideoPage(""), []);
});

test("resolveVideoApp: iframe -> vimeos -> POST #playback -> m3u8 con X-XVS-Playback", async () => {
  const credential = "a".repeat(64);
  const restore = mockFetch({
    "videoapp.mov/e/tv/1396/1/1": '<html><iframe src="https://vimeos.net/embed-abc.html"></iframe></html>',
    "vimeos.net/embed-abc.html": () =>
      '<form id="playback" action="/play" method="post"><input type="hidden" name="pg_challenge" value="abc123"></form>',
    "vimeos.net/play": (url, init) => {
      assert.strictEqual(init.method, "POST", "debe enviar el formulario por POST");
      assert.ok(String(init.body).indexOf("pg_challenge=abc123") !== -1, "debe llevar pg_challenge");
      return '<script>{"credential":"' + credential + '","url":"https:\\/\\/cdn.vimeos.net\\/hls2\\/x\\/_h\\/index-v1-a1.m3u8"}</script>';
    },
  });
  try {
    // Vía resolveOne: comprueba además que detectResolver enruta videoapp.mov.
    const out = await resolvers.resolveOne("https://videoapp.mov/e/tv/1396/1/1");
    assert.ok(out && out.url, "debe devolver un stream");
    assert.ok(/\.m3u8/.test(out.url), "la URL final debe ser HLS");
    assert.ok(!/\\/.test(out.url), "las barras escapadas deben normalizarse");
    assert.strictEqual(out.headers["X-XVS-Playback"], credential, "el CDN exige la credencial");
    assert.ok(!out.headers.Referer, "vimeos rechaza el Referer");
  } finally {
    restore();
  }
});

test("player.php?server=videoapp se enruta a videoapp y envía el POST #playback", async () => {
  // Caso REAL de cuevanas3.pro: los embeds son
  //   player.php?t=<token>&server=vimeos|videoapp
  // El host visible es cuevanas3.pro, así que sin mirar `server=` este caso
  // (videoapp) acababa en el resolver genérico, que no envía el formulario
  // #playback y por tanto nunca obtiene el m3u8. `server=vimeos` funcionaba de
  // rebote porque el literal "vimeos" viaja en la query.
  const cred = "b".repeat(64);
  const restore = mockFetch({
    "cuevanas3.pro/player.php": '<form id="playback" action="/play"><input name="pg_challenge" value="Z9"></form>',
    "cuevanas3.pro/play": (url, init) => {
      assert.strictEqual(init.method, "POST", "debe enviar el intersticial por POST");
      assert.ok(String(init.body).indexOf("pg_challenge=Z9") !== -1);
      return '<script>{"credential":"' + cred + '","url":"https:\\/\\/vimeos.net\\/hls2\\/a\\/_h\\/index-v1-a1.m3u8"}</script>';
    },
  });
  try {
    const out = await resolvers.resolveOne("https://cuevanas3.pro/player.php?t=tok&server=videoapp");
    assert.ok(out && /\.m3u8$/.test(out.url), "debe llegar al m3u8: " + JSON.stringify(out));
    assert.strictEqual(out.headers["X-XVS-Playback"], cred, "el CDN exige la credencial");
    assert.ok(!out.headers.Referer, "no debe mandar Referer al CDN");
  } finally {
    restore();
  }
});

test("cuevana.unwrapPlayer saca el host de vídeo de un player.php sin \"var url\"", async () => {
  const cue = require("../plugins/cuevana.js").__test;
  assert.ok(cue && typeof cue.unwrapPlayer === "function");

  // player.php tal como lo sirve el sitio: sin `var url='…'`, sólo JS con la URL
  // del host embebida (y con barras escapadas). Antes se devolvía intacto.
  const restore = mockFetch({
    "player.php": 'var p=new Player();p.setup({file:"https:\\/\\/voe.sx\\/e\\/abc123"});',
    "voe.sx/e/abc123": '<html><script>window.m3u8="https://cdn.voe.sx/x/master.m3u8";</script></html>',
    "cdn.voe.sx": "#EXTM3U",
  });
  try {
    const item = await cue.unwrapPlayer({ url: "https://cuevanas3.pro/player.php?t=tok&server=voe" });
    assert.ok(/voe\.sx/.test(item.url), "debe extraer la URL del host, no dejar el player.php");
    assert.ok(!/player\.php/.test(item.url));
  } finally {
    restore();
  }

  // Un host con flujo propio se devuelve intacto (lo resuelve resolvers.js).
  const untouched = await cue.unwrapPlayer({ url: "https://videoapp.mov/e/movie/912649" });
  assert.strictEqual(untouched.url, "https://videoapp.mov/e/movie/912649");
});

test("core.deadline corta búsquedas lentas en vez de colgarse", async () => {
  // Determinista: la promesa lenta tarda 3 s frente a un presupuesto de 120 ms,
  // así que la holgura (1.5 s) es amplia y no depende de la carga del CI.
  const budget = core.deadline(120);
  const slow = new Promise((r) => setTimeout(() => r(["tarde"]), 3000));
  const t = Date.now();
  const out = await budget.guard(slow, []);
  const ms = Date.now() - t;
  assert.deepStrictEqual(out, [], "debe caer al valor por defecto");
  assert.ok(ms < 1500, "debe cortar antes que la promesa lenta (fue " + ms + " ms)");
  // No se comprueba `expired()` aquí: si el temporizador dispara justo al
  // cumplirse el plazo, puede quedar 1 ms de margen y daría intermitencia
  // (visto 1 de cada 5 corridas). El agotamiento real se prueba con 0 ms.

  // Presupuesto sano: no corta nada.
  const fresh = core.deadline(5000);
  assert.strictEqual(fresh.expired(), false);
  assert.deepStrictEqual(await fresh.guard(Promise.resolve(["ok"]), []), ["ok"]);

  // `0` es "agotado", no "sin valor" (antes `ms || 9000` lo convertía en 9 s).
  const dead = core.deadline(0);
  assert.strictEqual(dead.expired(), true, "deadline(0) debe estar agotado");
  assert.strictEqual(dead.left(), 0);
  const t2 = Date.now();
  const guarded = await dead.guard(new Promise((r) => setTimeout(() => r(["x"]), 3000)), []);
  assert.deepStrictEqual(guarded, []);
  assert.ok(Date.now() - t2 < 1500, "no debe esperar a la promesa lenta");
});

test("sortByLang prioriza Latino y es estable", () => {
  const list = [
    { lang: "SUB", url: "a" },
    { lang: "ESP", url: "b" },
    { lang: "LAT", url: "c" },
    { lang: "", url: "d" },
    { lang: "latino", url: "e" },
  ];
  const out = core.sortByLang(list);
  assert.deepStrictEqual(out.map((x) => x.lang), ["LAT", "latino", "ESP", "SUB", ""]);
  // No muta el original.
  assert.strictEqual(list[0].lang, "SUB");
  // Acepta `language` además de `lang`, y listas vacías/nulas.
  assert.deepStrictEqual(core.sortByLang([{ language: "ESP" }, { language: "LAT" }]).map((x) => x.language), ["LAT", "ESP"]);
  assert.deepStrictEqual(core.sortByLang(null), []);
});

test("normalizeVimeosHost no toca el host del grant (ni .zip ni ?srv=)", () => {
  const n = resolvers.normalizeVimeosHost;
  // El CDN responde SÓLO en el host que firma el grant. Reescribir .zip -> .net
  // o `srv=sN` -> sN.vimeos.net devolvía 403 nginx con la lista de fuentes
  // perfecta (regresión de la v0.0.4). El helper es identidad.
  assert.strictEqual(n("https://p3.vimeos.zip/hls2/a/master.m3u8"), "https://p3.vimeos.zip/hls2/a/master.m3u8");
  assert.strictEqual(n("https://vimeos.zip/x.m3u8"), "https://vimeos.zip/x.m3u8");
  assert.strictEqual(n("https://p3.vimeos.zip/x/index.m3u8?srv=s12&t=1"), "https://p3.vimeos.zip/x/index.m3u8?srv=s12&t=1");
  assert.strictEqual(n("https://s9.vimeos.net/a.m3u8"), "https://s9.vimeos.net/a.m3u8");
  assert.strictEqual(n("https://s10.vimeos.net/a.m3u8?srv=direct"), "https://s10.vimeos.net/a.m3u8?srv=direct");
  assert.strictEqual(n("https://cdn.otro.com/a.m3u8"), "https://cdn.otro.com/a.m3u8");
  assert.strictEqual(n("//s4.vimeos.net/a.m3u8"), "https://s4.vimeos.net/a.m3u8");
  assert.strictEqual(n(""), "");
});

test("resolveVimeos conserva el host del grant (.zip incluido)", async () => {
  // Flujo completo: el grant llega con host p3.vimeos.zip y ?srv=s12; la URL
  // emitida debe ser exactamente la del grant, porque es la única que el CDN
  // entrega (p3.vimeos.zip -> 200, s12.vimeos.net -> ni conecta).
  const cred = "d".repeat(64);
  const grantUrl = "https://p3.vimeos.zip/hls2/a/_h/index-v1-a1.m3u8?srv=s12";
  const restore = mockFetch({
    "videoapp.mov/e/movie/912649": '<html><iframe src="https://vimeos.net/embed-z.html"></iframe></html>',
    "vimeos.net/embed-z.html": () =>
      "<script>XVSPlaybackGuard.create(" + JSON.stringify({ url: grantUrl, credential: cred }) + ");</script>",
  });
  try {
    const out = await resolvers.resolveOne("https://videoapp.mov/e/movie/912649");
    assert.ok(out && out.url, "debe resolver");
    assert.strictEqual(out.url, grantUrl, "la URL emitida es la del grant");
    assert.strictEqual(out.headers["X-XVS-Playback"], cred);
    assert.ok(out.headers["User-Agent"], "el CDN exige User-Agent");
  } finally {
    restore();
  }
});

/* ------------------------------------------------------------------ UnLimPlay */

test("unlimplayApiFor traduce el embed a su endpoint JSON", () => {
  assert.strictEqual(
    resolvers.unlimplayApiFor("https://unlimplay.com/f/embed/movie/550"),
    "https://unlimplay.com/api/v1/movie/550"
  );
  assert.strictEqual(
    resolvers.unlimplayApiFor("https://unlimplay.com/f/embed/tv/1399/2/3"),
    "https://unlimplay.com/api/v1/tv/1399/2/3"
  );
  // Sin ruta de embed reconocible no se inventa una URL.
  assert.strictEqual(resolvers.unlimplayApiFor("https://unlimplay.com/img/x.png"), "");
  assert.strictEqual(resolvers.unlimplayApiFor(""), "");
});

test("resolveUnlimplay saca el HLS de la lista de servidores de su API", async () => {
  // UnLimPlay no publica el .m3u8 en el iframe (lo pinta por JS); la lista de
  // servidores sí llega por /api/v1 y cada entrada es un embed resoluble.
  const restore = mockFetch({
    "unlimplay.com/f/embed/movie/912649": "<html><body>Espere, cargando lista de servidores…</body></html>",
    "unlimplay.com/api/v1/movie/912649": JSON.stringify({
      sources: [
        { server: "VidHide", lang: "latino", type: "hls", url: "https://dintezuvio.com/e/abc123" },
      ],
    }),
    "dintezuvio.com/e/abc123": 'var links={"hls4":"https://cdn.vidhide.example/master.m3u8"}',
  });
  try {
    const out = await resolvers.resolveOne("https://unlimplay.com/f/embed/movie/912649");
    assert.ok(out && out.url, "debe resolver un stream: " + JSON.stringify(out));
    assert.ok(/\.m3u8/.test(out.url), "debe ser HLS: " + out.url);
  } finally {
    restore();
  }
});

test("resolveUnlimplay no lanza si el player no responde", async () => {
  const restore = mockFetch({
    "unlimplay.com/f/embed/movie/550": "<html>sin nada útil</html>",
  });
  try {
    assert.strictEqual(await resolvers.resolveOne("https://unlimplay.com/f/embed/movie/550"), null);
  } finally {
    restore();
  }
});

/* ------------------------------------------------------- CineHax (formato nuevo) */

test("CineHax ya no descarta UnLimPlay y lo usa como respaldo por TMDB", () => {
  const cine = require("../plugins/cinehax.js").__test;
  // El slug es decorativo: el sitio sólo mira el id.
  assert.strictEqual(cine.pageUrlFor("550", true, null, null), "https://cinehax.com/pelicula/550-x/");
  assert.strictEqual(
    cine.pageUrlFor("1396", false, 2, 3),
    "https://cinehax.com/serie/1396-x/temporada-2/episodio-3/"
  );
  assert.strictEqual(cine.unlimplayUrlFor("550", true, null, null), "https://unlimplay.com/f/embed/movie/550");
  assert.strictEqual(
    cine.unlimplayUrlFor("1396", false, 2, 3),
    "https://unlimplay.com/f/embed/tv/1396/2/3"
  );
  // UnLimPlay es un reproductor: debe sobrevivir al filtro de publicidad.
  const html = '<iframe src="https://unlimplay.com/f/embed/movie/550"></iframe>';
  assert.deepStrictEqual(cine.embedsOf(html, "https://cinehax.com/pelicula/550-x/"), [
    "https://unlimplay.com/f/embed/movie/550",
  ]);
  // …pero sus imágenes y el propio cinehax sí se descartan.
  const ads =
    '<img src="https://unlimplay.com/img/unlimplay-player.png">' +
    '<iframe src="https://cinehax.com/ficha/550"></iframe>';
  assert.deepStrictEqual(cine.embedsOf(ads, "https://cinehax.com/pelicula/550-x/"), []);
});

test("CineHax resuelve de punta a punta con el respaldo UnLimPlay", async () => {
  const restore = mockFetch({
    "cinehax.com/pelicula/912649-x": "<html><title>Venom: El último baile</title>Espere, cargando lista de servidores…</html>",
    "unlimplay.com/f/embed/movie/912649": "<html>Espere, cargando lista de servidores…</html>",
    "unlimplay.com/api/v1/movie/912649": JSON.stringify({
      sources: [{ server: "VidHide", lang: "latino", type: "hls", url: "https://dintezuvio.com/e/abc123" }],
    }),
    "dintezuvio.com/e/abc123": 'var links={"hls4":"https://cdn.vidhide.example/master.m3u8"}',
  });
  try {
    const cine = require("../plugins/cinehax.js");
    const streams = await cine.getStreams("912649", "movie");
    assert.ok(streams.length >= 1, "debe devolver al menos un stream");
    assert.ok(/\.m3u8/.test(streams[0].url), "el stream debe ser HLS: " + streams[0].url);
  } finally {
    restore();
  }
});

/* ------------------------------------------------------------------ subtítulos */

test("los subtítulos emiten `name` (el campo que lee la app), no sólo `label`", async () => {
  // El contrato de Nuvio (PluginSubtitleResult) es { url, language, name,
  // headers }. `label` no se deserializa: sin `name`, el reproductor mostraba
  // la pista sin nombre.
  const subsLib = require("../lib/subs.js");
  const restore = mockFetch({
    "opensubtitles-v3.strem.io/subtitles/movie/tt0137523": JSON.stringify({
      subtitles: [{ url: "https://subs5.strem.io/x/spa.srt", lang: "spa", releaseGroup: "LAT" }],
    }),
  });
  try {
    const list = await subsLib.getSubtitles("movie", "tt0137523", {});
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].language, "es");
    assert.ok(/^Español/.test(list[0].name || ""), "name: " + list[0].name);
    assert.strictEqual(list[0].name, list[0].label);
  } finally {
    restore();
  }
});

/* ------------------------------------------------------------------ clave TMDB */

test("core usa la TMDB_API_KEY que inyecta Nuvio y cae a la de reserva", () => {
  // Nuvio define globalThis.TMDB_API_KEY antes de evaluar el bundle.
  assert.strictEqual(typeof core.tmdbKey, "function");
  assert.ok(core.FALLBACK_TMDB_API_KEY.length >= 32);
  const key = core.tmdbKey();
  assert.ok(typeof key === "string" && key.length >= 32, "clave: " + key);
});

/* ---------------------------------------------------- familia wp-api (wpfamily) */

const family = require("../lib/wpfamily.js");

test("wpfamily: slugifica título + año como los sitios wp-api", () => {
  assert.strictEqual(family.slugify("Alta Fidelidad", 2000), "alta-fidelidad-2000");
  assert.strictEqual(family.slugify("El Club de la Pelea", 1999), "el-club-de-la-pelea-1999");
  assert.strictEqual(family.slugify("Breaking Bad", null), "breaking-bad");
});

test("wpfamily: normaliza idioma y calidad del API", () => {
  assert.strictEqual(family.langCode("Latino"), "LAT");
  assert.strictEqual(family.langCode("Latino - Inglés"), "LAT");
  assert.strictEqual(family.langCode("Subtitulado"), "SUB");
  assert.strictEqual(family.langCode("Castellano"), "ESP");
  assert.strictEqual(family.qualityFromText("Full HD"), "1080p");
  assert.strictEqual(family.qualityFromText("Dual 1080p"), "1080p");
  assert.strictEqual(family.qualityFromText("4K UHD"), "4K");
  assert.strictEqual(family.qualityFromText("720p"), "720p");
});

const FAMILY_POSTS = {
  posts: [
    { _id: 1, title: "Alta Fidelidad (2000)", slug: "alta-fidelidad-2000", type: "movies", release_date: "2000-03-17" },
    { _id: 2, title: "Alta Fidelidad (2020)", slug: "alta-fidelidad-2020", type: "movies", release_date: "2020-01-01" },
    // Copia de episodio que el buscador devuelve mezclada: debe descartarse.
    { _id: 3, title: "Breaking Bad: Temporada 5 Episodio 16", slug: "bb-s5e16", type: "episodes" },
  ],
};

test("wpfamily: la búsqueda descarta fichas de episodios y puntúa por título+año", async () => {
  const restore = mockFetch({ "wp-api/v1/search": JSON.stringify({ data: FAMILY_POSTS }) });
  try {
    const posts = await family.searchApi({ api: "https://sitio.test/wp-api/v1", headers: {} }, "alta fidelidad", "movies", 1);
    assert.deepStrictEqual(posts.map((p) => p.id), ["1", "2"], "los episodios no son fichas");
    const best = family.pickPost(posts, { titles: ["Alta Fidelidad"], year: 2000 }, true);
    assert.strictEqual(best.id, "1", "debe preferir el año exacto");
  } finally {
    restore();
  }
});

test("wpfamily.episodeIds devuelve todas las copias del episodio", async () => {
  // Gnula duplica los capítulos y sólo una copia tiene servidores.
  const restore = mockFetch({
    "single/episodes/list": JSON.stringify({
      data: {
        posts: [
          { _id: 41, season_number: 1, episode_number: 1 },
          { _id: 42, season_number: 1, episode_number: 1 },
          { _id: 43, season_number: 1, episode_number: 2 },
        ],
      },
    }),
  });
  try {
    const ids = await family.episodeIds({ api: "https://sitio.test/wp-api/v1", headers: {} }, "7", 1, 1);
    assert.deepStrictEqual(ids, ["41", "42"]);
  } finally {
    restore();
  }
});

test("cinecalidad: TMDB -> búsqueda -> player -> Vimeos -> HLS (y descarta embed.html)", async () => {
  const restore = mockFetch({
    // La ficha por slug directo falla a propósito: así se ejercita el buscador.
    "single/movies?slug=": () => undefined,
    "api.themoviedb.org/3/movie/550": JSON.stringify({
      title: "El club de la pelea",
      original_title: "Fight Club",
      release_date: "1999-10-15",
      external_ids: { imdb_id: "tt0137523" },
    }),
    "wp-api/v1/search": JSON.stringify({
      data: {
        posts: [
          { _id: 47951, title: "Fight Club (1999)", slug: "fight-club-1999", type: "movies", release_date: "1999-10-15" },
        ],
      },
    }),
    "player?postId=47951": JSON.stringify({
      data: {
        embeds: [
          { url: "https://vimeos.net/embed-abc123.html", server: "Online", language: "Latino", quality: "Full HD" },
          // El «reproductor» interno del sitio no es un vídeo: debe descartarse.
          { url: "https://cinecalidad.org/embed.html?id=47951", server: "Online", language: "Latino", quality: "Full HD" },
        ],
      },
    }),
    "vimeos.net/embed-abc123.html": () =>
      '<script>{"credential":"' + "a".repeat(64) + '","url":"https:\\/\\/p3.vimeos.net\\/hls2\\/a\\/_h\\/index-v1-a1.m3u8?srv=s12"}</script>',
  });
  try {
    const streams = await require("../plugins/cinecalidad.js").getStreams("550", "movie");
    assert.strictEqual(streams.length, 1, "un solo stream (el embed.html se descarta)");
    assert.ok(/\.m3u8/.test(streams[0].url), "debe ser HLS: " + streams[0].url);
    assert.strictEqual(streams[0].provider, "cinecalidad");
    assert.ok(/^Cinecalidad ·/.test(streams[0].name), streams[0].name);
  } finally {
    restore();
  }
});

test("gnula: elige la copia del episodio que sí tiene servidores", async () => {
  const restore = mockFetch({
    "api.themoviedb.org/3/tv/1396": JSON.stringify({
      name: "Breaking Bad",
      original_name: "Breaking Bad",
      first_air_date: "2008-01-20",
    }),
    "single/tvshows?slug=breaking-bad-2008": JSON.stringify({
      data: { _id: 42836, title: "Breaking Bad (2008)", slug: "breaking-bad-2008", type: "tvshows", release_date: "2008-01-20" },
    }),
    "single/episodes/list": JSON.stringify({
      data: {
        posts: [
          { _id: 42841, season_number: 1, episode_number: 1 },
          { _id: 42842, season_number: 1, episode_number: 1 },
        ],
      },
    }),
    // La primera copia está vacía; la segunda trae el player.
    "player?postId=42841": JSON.stringify({ data: { embeds: [] } }),
    "player?postId=42842": JSON.stringify({
      data: {
        embeds: [{ url: "https://videoapp.zip/e/tv/1396/1/1", server: "Online", language: "Latino", quality: "Full HD" }],
      },
    }),
    "videoapp.zip/e/tv/1396/1/1": '<html><iframe src="https://vimeos.net/embed-y.html"></iframe></html>',
    "vimeos.net/embed-y.html": () =>
      '<script>{"credential":"' + "b".repeat(64) + '","url":"https:\\/\\/vimeos.net\\/hls2\\/b\\/_h\\/index-v1-a1.m3u8"}</script>',
  });
  try {
    const streams = await require("../plugins/gnula.js").getStreams("1396", "tv", 1, 1);
    assert.strictEqual(streams.length, 1, "un stream (la copia vacía se salta)");
    assert.ok(/\.m3u8/.test(streams[0].url), "debe ser HLS: " + streams[0].url);
    assert.ok(/T1E1/.test(streams[0].title), streams[0].title);
  } finally {
    restore();
  }
});

/* ------------------------------------------------------- plugins wp-api nuevos */

test("los tres plugins nuevos existen, exportan y apuntan a su dominio", () => {
  for (const [file, base, id] of [
    ["hackstore", "https://hackstore.mx", "hackstore"],
    ["gnula", "https://gnula.la", "gnula"],
    ["cinecalidad", "https://cinecalidad.org", "cinecalidad"],
  ]) {
    const mod = require(`../plugins/${file}.js`);
    assert.strictEqual(typeof mod.getStreams, "function", file + " getStreams");
    assert.strictEqual(typeof mod.getSubtitles, "function", file + " getSubtitles");
    assert.strictEqual(mod.__test.CFG.base, base, file + " base");
    assert.strictEqual(mod.__test.CFG.api, base + "/wp-api/v1", file + " api");
    assert.strictEqual(mod.__test.CFG.providerId, id, file + " providerId");
  }
});

test("los tres plugins están en el manifest con su bundle", () => {
  const manifest = require("../manifest.json");
  const ids = manifest.scrapers.map((s) => s.id);
  for (const id of ["hackstore", "gnula", "cinecalidad"]) {
    assert.ok(ids.indexOf(id) !== -1, id + " no está en el manifest");
    const scraper = manifest.scrapers.find((s) => s.id === id);
    assert.ok(require("fs").existsSync(require("path").join(__dirname, "..", scraper.filename)), id + " sin bundle");
    assert.deepStrictEqual(scraper.supportedTypes.sort(), ["movie", "tv"]);
  }
});

test("hackstore resuelve una serie por la lista de episodios", async () => {
  const restore = mockFetch({
    "single/tvshows?slug=breaking-bad-2008": JSON.stringify({
      data: { _id: 24993, title: "Breaking Bad (2008)", slug: "breaking-bad-2008", type: "tvshows", release_date: "2008-01-20" },
    }),
    "single/episodes/list": JSON.stringify({ data: { posts: [{ _id: 65368, season_number: 1, episode_number: 1 }] } }),
    "player?postId=65368": JSON.stringify({
      data: {
        embeds: [
          { url: "https://videoapp.zip/e/tv/1396/1/1", server: "Online", language: "Latino", quality: "Full HD" },
        ],
      },
    }),
    "videoapp.zip/e/tv/1396/1/1": '<html><iframe src="https://vimeos.net/embed-z.html"></iframe></html>',
    "vimeos.net/embed-z.html": () =>
      '<script>{"credential":"' + "b".repeat(64) + '","url":"https:\\/\\/vimeos.net\\/hls2\\/b\\/_h\\/index-v1-a1.m3u8"}</script>',
  });
  try {
    const plugin = require("../plugins/hackstore.js");
    const streams = await plugin.getStreams("1396", "tv", 1, 1);
    assert.strictEqual(streams.length, 1, "debe devolver un stream");
    assert.ok(/\.m3u8/.test(streams[0].url), "debe ser HLS: " + streams[0].url);
    assert.strictEqual(streams[0].provider, "hackstore");
  } finally {
    restore();
  }
});

runQueue()
  .then(() => integration())
  .then(() => {
    console.log(`\n${passed} pruebas unitarias + integración OK`);
  })
  .catch((err) => {
    console.error(`✖ integración: ${err.message}`);
    process.exitCode = 1;
  });
