#!/usr/bin/env node
/**
 * dev/debug-vimeos.js — diagnóstico TEMPORAL de reproducción.
 *
 * Preguntas que responde:
 *   1. ¿Qué URL exacta y qué cabeceras emite el plugin para un título?
 *   2. ¿Qué contesta el CDN con cada combinación de cabeceras (y qué cuerpo)?
 *   3. ¿Qué cabeceras manda de verdad el player de vimeos? (su propio JS)
 */
const providers = ["videoapp", "cuevana", "flixlatam"];

const trace = [];
const bodies = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = function (url, init) {
  const method = (init && init.method) || "GET";
  return realFetch(url, init).then(
    async function (res) {
      let body = "";
      try {
        body = await res.clone().text();
      } catch (e) {
        body = "";
      }
      trace.push({ method: method, status: res.status, url: String(url) });
      bodies.set(String(url), body);
      return res;
    },
    function (err) {
      trace.push({ method: method, status: 0, url: String(url), error: String(err && err.message) });
      throw err;
    }
  );
};

function line() {
  console.log("-".repeat(70));
}

async function tryFetch(url, headers, label) {
  try {
    const res = await realFetch(url, { headers: headers, redirect: "follow" });
    const body = await res.text();
    const isHls = body.indexOf("#EXTM3U") !== -1;
    console.log(
      `  · ${label} -> HTTP ${res.status}${isHls ? " · #EXTM3U" : ""} · ${res.headers.get("content-type") || "?"} · ${body.length}b`
    );
    if (res.status >= 400) console.log(`      cuerpo: ${body.replace(/\s+/g, " ").slice(0, 220)}`);
    return { status: res.status, body: body };
  } catch (e) {
    console.log(`  · ${label} -> ❌ ${e.message}`);
    return { status: 0, body: "" };
  }
}

(async () => {
  for (const id of providers) {
    line();
    console.log(`### ${id}`);
    trace.length = 0;
    let streams = [];
    try {
      streams = (await require(`../providers/${id}.js`).getStreams("550", "movie")) || [];
    } catch (e) {
      console.log(`getStreams lanzó: ${e.message}`);
    }
    console.log("traza de red:");
    for (const t of trace) console.log(`  ${t.method} ${t.status} ${t.url.slice(0, 180)}`);
    for (const s of streams) {
      console.log(`stream: ${s.name} | ${s.quality} | ${s.type}`);
      console.log(`  URL: ${s.url}`);
      console.log(`  headers: ${JSON.stringify(s.headers)}`);
    }
    // Vuelca el HTML del embed de vimeos: cómo construye la petición el player.
    for (const t of trace) {
      if (!/vimeos|videoapp/.test(t.url) || !bodies.get(t.url)) continue;
      const html = bodies.get(t.url);
      if (!/credential|playback|EXTM3U/i.test(html)) continue;
      const at = html.search(/credential|playback/i);
      console.log(`HTML de ${t.url.slice(0, 100)} (alrededor de credential/playback):`);
      console.log(html.slice(Math.max(0, at - 500), at + 1200).replace(/\s+/g, " "));
      const hdrHints = html.match(/[^;{}]{0,120}(xhrSetup|X-XVS-Playback|x-xs-playback|xhr|headers)[^;{}]{0,200}/gi);
      if (hdrHints) {
        console.log("pistas de cabeceras en el player:");
        for (const h of hdrHints.slice(0, 8)) console.log("  * " + h.replace(/\s+/g, " ").slice(0, 260));
      }
    }
    const stream = streams[0];
    if (!stream) continue;
    const ua = stream.headers["User-Agent"];
    const cred = stream.headers["X-XVS-Playback"];
    const matrix = [
      ["como lo emite el plugin", stream.headers],
      ["sin cabeceras", {}],
      ["solo UA", { "User-Agent": ua }],
      ["UA + Referer vimeos.net/", { "User-Agent": ua, Referer: "https://vimeos.net/" }],
      ["UA + Referer + Origin vimeos.net", { "User-Agent": ua, Referer: "https://vimeos.net/", Origin: "https://vimeos.net" }],
      ["UA + Referer del sitio del embed", { "User-Agent": ua, Referer: "https://videoapp.mov/" }],
      ["UA + credential + Accept */*", { "User-Agent": ua, "X-XVS-Playback": cred, Accept: "*/*" }],
      ["UA + credential + Referer vimeos.net/", {
        "User-Agent": ua,
        "X-XVS-Playback": cred,
        Referer: "https://vimeos.net/",
      }],
      ["navegador completo (Sec-Fetch, Accept-Language)", {
        "User-Agent": ua,
        "X-XVS-Playback": cred,
        Accept: "*/*",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://vimeos.net",
        Referer: "https://vimeos.net/",
      }],
    ];
    console.log("matriz de cabeceras contra el master.m3u8:");
    for (const [label, headers] of matrix) await tryFetch(stream.url, headers, label);
    const hostSwap = stream.url.replace(/^https:\/\/[^/]+/, "https://vimeos.net");
    if (hostSwap !== stream.url) {
      console.log("mismo path en el host principal:");
      await tryFetch(hostSwap, { "User-Agent": ua, "X-XVS-Playback": cred }, "vimeos.net + credential");
    }
    const noQuery = stream.url.split("?")[0];
    console.log("sin query string:");
    await tryFetch(noQuery, stream.headers, "sin ?pg=…");
  }
  line();
  console.log("fin");
})();
