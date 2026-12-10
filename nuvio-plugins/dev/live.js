#!/usr/bin/env node
/**
 * dev/live.js — prueba EN VIVO contra los sitios reales.
 *
 *   node dev/live.js            # todo
 *   node dev/live.js cuevana    # un provider
 *
 * A diferencia de offline.test.js (sin red, con fetch simulado), esto sí sale a
 * internet: sirve para ejecutarlo desde GitHub Actions, donde el runner tiene
 * red y los sitios son alcanzables. En el sandbox de desarrollo no hay salida a
 * esos hosts, y por eso las pruebas viven en Acciones.
 *
 * Qué comprueba por provider:
 *   1. TMDB responde (títulos/año)     → si no, se marca SKIP y no es un fallo.
 *   2. getStreams(movie)                → cuántos streams y de qué host.
 *   3. getStreams(tv, T1E1)             → lo mismo para series.
 *   4. Los streams tienen forma válida: url http(s), calidad, y `type` HLS/mp4.
 *
 * Un sitio que bloquea al runner (403/Cloudflare) da SKIP, no FAIL: el objetivo
 * es detectar que *nuestro* código resuelve, no castigar al sitio por su WAF.
 * Un fallo real (excepción, stream mal formado, URL que no es de vídeo) sí
 * falla la ejecución.
 *
 * Cuando un provider devuelve 0 streams, el SKIP incluye el porqué: si TMDB
 * respondió, si la búsqueda dio HTTP 403 (WAF) o si devolvió una página de
 * Cloudflare. Así se distingue un cambio de HTML (bug nuestro) de un bloqueo.
 */

const core = require("../lib/core.js");

const PROVIDERS = {
  cuevana: "../plugins/cuevana.js",
  lamovie: "../plugins/lamovie.js",
  sololatino: "../plugins/sololatino.js",
  pelisjuanita: "../plugins/pelisjuanita.js",
  latanime: "../plugins/latanime.js",
  zonaleros: "../plugins/zonaleros.js",
  flixlatam: "../plugins/flixlatam.js",
  moviemaster: "../plugins/moviemaster.js",
  videoapp: "../plugins/videoapp.js",
  cinehax: "../plugins/cinehax.js",
  hackstore: "../plugins/hackstore.js",
  gnula: "../plugins/gnula.js",
  cinecalidad: "../plugins/cinecalidad.js",
};

// Títulos estables y presentes en todos los catálogos (año + TMDB para series).
const CASES = [
  { label: "Venom: El último baile", tmdbId: 912649, mediaType: "movie" },
  { label: "Breaking Bad", tmdbId: 1396, mediaType: "tv", season: 1, episode: 1 },
];

const results = [];
let failed = 0;
// Providers que devolvieron streams pero el CDN no los entrega al reproductor.
const noPlay = [];

function record(provider, label, status, detail) {
  results.push({ provider, label, status, detail });
  const icon = status === "PASS" ? "✔" : status === "SKIP" ? "·" : "✖";
  console.log(`${icon} ${provider.padEnd(13)} ${label.padEnd(24)} ${status.padEnd(5)} ${detail || ""}`);
  if (status === "FAIL") failed += 1;
}

/** Un stream sólo es válido si apunta a un medio reproducible. */
function checkStream(stream) {
  if (!stream || typeof stream !== "object") return "stream vacío";
  if (!stream.url) return "sin url";
  if (!/^https?:\/\//i.test(stream.url) && !/^magnet:/i.test(stream.url)) return "url no http: " + stream.url.slice(0, 60);
  if (/\.(m3u8|mp4)(\?|$)/i.test(stream.url)) return "";
  // Algunos resolvers devuelven HLS sin extensión (master.m3u8?… ya cubierto);
  // se acepta si el campo `type` lo declara explícitamente.
  if (stream.type === "m3u8" || stream.type === "mp4" || stream.type === "mkv") return "";
  return "no parece vídeo: " + stream.url.slice(0, 80);
}

/**
 * Pide el medio con las cabeceras EXACTAS que recibe el reproductor.
 *
 * Hace falta porque tener streams con forma válida no significa que el CDN los
 * entregue: el fallo de v0.0.3 fue justo eso (la URL se emitía con el host
 * `vimeos.net` en vez del host del grant y el CDN contestaba 403 con la lista
 * de fuentes perfecta). Este sondeo no rompe el job —un CDN puede bloquear al
 * runner y funcionar en el móvil—, pero deja el dato en la tabla y avisa.
 */
async function probeStream(stream) {
  if (/^magnet:/i.test(stream.url || "")) return { ok: true, status: "torrent" };
  try {
    const res = await fetch(stream.url, {
      headers: { ...(stream.headers || {}), Range: "bytes=0-2047" },
      redirect: "follow",
    });
    const body = await res.text();
    const hls = body.indexOf("#EXTM3U") !== -1;
    const media = hls || /\.(mp4|mkv)(\?|$)/i.test(stream.url) || /video\//i.test(res.headers.get("content-type") || "");
    const ok = (res.status === 200 || res.status === 206 || res.status === 416) && media;
    return { ok: ok, status: res.status, hls: hls, body: body.slice(0, 120) };
  } catch (e) {
    return { ok: false, status: 0, error: e.message };
  }
}

async function runProvider(name) {
  let mod;
  try {
    mod = require(PROVIDERS[name]);
  } catch (err) {
    record(name, "-", "FAIL", "no se pudo cargar: " + err.message);
    return;
  }

  for (const c of CASES) {
    const label = c.mediaType === "movie" ? c.label : `${c.label} T${c.season}E${c.episode}`;
    const started = Date.now();
    let streams;
    try {
      streams = await core.withTimeout(
        Promise.resolve().then(() =>
          mod.getStreams(c.tmdbId, c.mediaType, c.season, c.episode)
        ),
        75000,
        null
      );
    } catch (err) {
      record(name, label, "FAIL", "excepción: " + (err && err.message));
      continue;
    }
    const ms = Date.now() - started;

    if (streams === null) {
      record(name, label, "SKIP", `sin respuesta en 75 s`);
      continue;
    }
    if (!Array.isArray(streams)) {
      record(name, label, "FAIL", "getStreams no devolvió un array: " + typeof streams);
      continue;
    }
    if (!streams.length) {
      // Vacío puede ser: el sitio no tiene el título, o nos bloqueó. Antes de
      // dar SKIP se comprueba si TMDB respondió: sin títulos no se busca nada
      // y el proveedor devuelve vacío por diseño, no por el sitio.
      let why = "sitio sin el título o bloqueado";
      try {
        const t = await core.tmdbInfo(c.tmdbId, c.mediaType);
        if (!t || !(t.titles || []).length) {
          why = "TMDB no devolvió títulos (sin buscar)";
        } else if (mod.__test && (mod.__test.searchProbe || mod.__test.apiProbe)) {
          // Diagnóstico del propio provider: ¿qué devolvió el sitio/API?
          let probe = "(sin diagnóstico)";
          if (mod.__test.searchProbe) probe = await mod.__test.searchProbe(t, c.mediaType !== "tv");
          else if (mod.__test.apiProbe) probe = await mod.__test.apiProbe(c.tmdbId);
          why = "TMDB OK (" + (t.titles[0] || "") + "); " + probe;
        } else {
          why = "TMDB OK (" + (t.titles[0] || "") + "); el sitio no dio coincidencia";
        }
      } catch (e) {
        why = "TMDB falló: " + e.message;
      }
      record(name, label, "SKIP", `0 streams (${ms} ms) — ${why}`);
      continue;
    }

    const bad = [];
    for (const s of streams) {
      const problem = checkStream(s);
      if (problem) bad.push(problem);
    }
    const hosts = [...new Set(streams.map((s) => {
      const m = String(s.url).match(/^https?:\/\/([^/]+)/i);
      return m ? m[1] : "?";
    }))].slice(0, 3);

    if (bad.length === streams.length) {
      record(name, label, "FAIL", `${streams.length} streams, ninguno válido: ${bad[0]}`);
      continue;
    }
    const langs = [...new Set(streams.map((s) => (s.name || "").split("·")[1] || "").filter(Boolean))].slice(0, 3);

    // Sondear hasta 2 streams: la forma de la URL no garantiza que el CDN
    // entregue el medio (fue el bug de v0.0.3: host reescrito -> 403).
    const probed = [];
    for (const s of streams.slice(0, 2)) {
      const p = await probeStream(s);
      probed.push(p);
      if (p.ok) break;
    }
    const playable = probed.filter((p) => p.ok).length;
    const playNote = playable
      ? " · ▶ reproducible"
      : ` · ⛔ no reproducible (${probed.map((p) => (p.status ? "HTTP " + p.status : p.error || "sin respuesta")).join(", ")})`;
    if (!playable) noPlay.push(`${name} ${label} (${hosts.join(",")})`);

    record(
      name,
      label,
      "PASS",
      `${streams.length} streams (${ms} ms) · ${hosts.join(", ")}${langs.length ? " · " + langs.join("/") : ""}${playNote}`
    );
  }
}

async function main() {
  const only = process.argv[2];
  const names = only ? [only] : Object.keys(PROVIDERS);
  if (only && !PROVIDERS[only]) {
    console.error(`Provider desconocido: ${only}. Válidos: ${Object.keys(PROVIDERS).join(", ")}`);
    process.exit(2);
  }

  // 1) TMDB: si no hay red, todo lo demás sería un falso SKIP.
  let tmdbOk = false;
  try {
    const info = await core.tmdbInfo(912649, "movie");
    tmdbOk = !!(info && info.year);
    console.log(`TMDB: ${tmdbOk ? "OK (" + info.titles[0] + " " + info.year + ")" : "sin datos"}`);
  } catch (err) {
    console.log("TMDB: error " + err.message);
  }

  for (const name of names) {
    await runProvider(name);
  }

  // Resumen (queda en $GITHUB_STEP_SUMMARY si se define).
  const pass = results.filter((r) => r.status === "PASS").length;
  const skip = results.filter((r) => r.status === "SKIP").length;
  const fail = results.filter((r) => r.status === "FAIL").length;
  const line = `${pass} PASS · ${skip} SKIP · ${fail} FAIL`;
  console.log(`\n${line}`);
  if (noPlay.length) {
    // Aviso, no fallo: un CDN puede bloquear la IP del runner y servir bien en
    // el móvil. Pero si NINGÚN provider reproduce, el problema es del plugin
    // (host o cabeceras) y hay que mirarlo antes de publicar.
    console.log(`\n⚠️ ${noPlay.length} caso(s) con lista de fuentes pero medio no reproducible:`);
    for (const item of noPlay) console.log(`   · ${item}`);
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const fs = require("fs");
    const rows = results
      .map((r) => `| ${r.provider} | ${r.label} | ${r.status === "PASS" ? "✅" : r.status === "SKIP" ? "⏭️" : "❌"} | ${r.detail || ""} |`)
      .join("\n");
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        `## Prueba en vivo de los providers`,
        "",
        `TMDB: ${tmdbOk ? "OK" : "sin datos"}`,
        "",
        `**${line}**`,
        "",
        "| Provider | Caso | Estado | Detalle |",
        "|---|---|---|---|",
        rows,
        "",
        "> SKIP = el sitio no tiene el título o bloqueó al runner (Cloudflare/403).",
        "> FAIL = error de nuestro código o stream mal formado.",
        "> ▶/⛔ = el CDN entrega (o no) el medio con las cabeceras que emite el plugin.",
        noPlay.length
          ? "> ⚠️ Con lista de fuentes pero sin medio reproducible: " + noPlay.join(" · ")
          : "> Todos los casos con streams respondieron con vídeo.",
        "",
      ].join("\n")
    );
  }

  // Anotaciones: además del resumen (que no siempre se puede leer por API),
  // se emiten ::notice por provider. Así el resultado queda consultable con
  // `gh api .../check-runs/<job>/annotations` sin abrir la UI.
  for (const name of names) {
    const mine = results.filter((r) => r.provider === name);
    if (!mine.length) continue;
    const p = mine.filter((r) => r.status === "PASS").length;
    const s = mine.filter((r) => r.status === "SKIP").length;
    const f = mine.filter((r) => r.status === "FAIL").length;
    const detail = mine
      .map((r) => `${r.label}: ${r.status}${r.detail ? " (" + r.detail + ")" : ""}`)
      .join(" | ");
    const level = f ? "error" : p ? "notice" : "warning";
    console.log(`::${level} title=${name} ${p}PASS/${s}SKIP/${f}FAIL::${detail}`);
  }
  console.log(`::notice title=Resumen::${line}`);
  if (noPlay.length) {
    console.log(`::warning title=Reproducción::${noPlay.length} caso(s) con streams que el CDN no entrega: ${noPlay.join(" · ")}`);
  }

  // Sólo los fallos reales rompen el job.
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("error inesperado:", err && err.stack);
  process.exit(1);
});
