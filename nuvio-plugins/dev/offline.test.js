#!/usr/bin/env node
/**
 * dev/offline.test.js — pruebas sin red de las piezas críticas.
 *   node dev/offline.test.js
 *
 *  · utilidades de texto y scoring
 *  · SHA-256 / AES-256-CBC / HMAC contra node:crypto
 *  · unpacker de P.A.C.K.E.R. y parser de `dataLink` cifrado
 *  · descifrado del payload de Youplex
 *  · integración de los 4 providers con un `fetch` simulado (sin red)
 */

const assert = require("assert");
const nc = require("crypto");

const core = require("../lib/core.js");
const cryptoLib = require("../lib/crypto.js");
const resolvers = require("../lib/resolvers.js");
const players = require("../lib/players.js");

let passed = 0;
const pending = [];

function check(name, err) {
  if (err) {
    console.error(`✖ ${name}\n  ${err.message}`);
    process.exitCode = 1;
    return;
  }
  passed += 1;
  console.log(`✔ ${name}`);
}

/** Ejecuta una prueba (síncrona o que devuelve promesa). */
function test(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      pending.push(result.then(() => check(name)).catch((err) => check(name, err)));
    } else {
      check(name);
    }
  } catch (err) {
    check(name, err);
  }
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
    const target = String(url);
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

  /* Youplex: payload cifrado de su API */
  const secret = "yp_sw_v6_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c";
  const yiv = "deadbeef";
  const yPlain = JSON.stringify({
    success: true,
    sources: [{ url: "https://cdn.example/yp/master.m3u8", quality: "1080p", server: "Movi47" }],
  });
  const keystream = [];
  let counter = 0;
  while (keystream.length < Buffer.byteLength(yPlain)) {
    keystream.push(...nc.createHash("sha256").update(`${secret}:${yiv}:${counter}`).digest());
    counter += 1;
  }
  const yData = Buffer.from([...Buffer.from(yPlain)].map((b, i) => b ^ keystream[i])).toString("base64");
  const yTag = nc.createHmac("sha256", secret).update(`${yiv}.${yData}`).digest("hex").slice(0, 32);

  restore = mockFetch({
    "api.themoviedb.org/3/movie/550": JSON.stringify({ title: "Venom", release_date: "2018-10-03" }),
    "api.youplex.site/scrape": JSON.stringify({ encrypted: true, enc: { iv: yiv, data: yData, tag: yTag } }),
  });

  try {
    const yp = require("../providers/youplex.js");
    const streams = await yp.getStreams("550", "movie", null, null);
    assert.strictEqual(streams.length, 1, `esperaba 1 stream, llegaron ${streams.length}`);
    assert.strictEqual(streams[0].quality, "1080p");
    console.log("✔ Youplex: API firmada -> payload cifrado -> HLS");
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

test("el payload cifrado de Youplex se descifra", () => {
  const { decryptPayload } = require("../plugins/youplex.js").__test || {};
  assert.ok(decryptPayload, "el plugin debe exportar __test.decryptPayload");

  const secret = "yp_sw_v6_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c";
  const iv = "a1b2c3d4";
  const plain = JSON.stringify({ success: true, sources: [{ url: "https://cdn.example/x.m3u8", quality: "1080p" }] });
  const keystream = [];
  let counter = 0;
  while (keystream.length < Buffer.byteLength(plain)) {
    keystream.push(...nc.createHash("sha256").update(`${secret}:${iv}:${counter}`).digest());
    counter += 1;
  }
  const data = Buffer.from([...Buffer.from(plain)].map((b, i) => b ^ keystream[i])).toString("base64");
  const tag = nc.createHmac("sha256", secret).update(`${iv}.${data}`).digest("hex").slice(0, 32);
  const decoded = decryptPayload({ success: true, encrypted: true, enc: { iv, data, tag } });
  assert.ok(decoded);
  assert.strictEqual(decoded.sources[0].url, "https://cdn.example/x.m3u8");
});

Promise.all(pending)
  .then(() => integration())
  .then(() => {
    console.log(`\n${passed} pruebas unitarias + integración OK`);
  })
  .catch((err) => {
    console.error(`✖ integración: ${err.message}`);
    process.exitCode = 1;
  });
