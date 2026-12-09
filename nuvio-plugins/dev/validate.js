#!/usr/bin/env node
/**
 * dev/validate.js — revisa el paquete que descarga Nuvio antes de publicarlo.
 *
 *   node dev/validate.js
 *
 * Comprueba:
 *  1. manifest.json: objeto raíz con scrapers y cada entrada con los campos que
 *     lee la app (id, name, filename, supportedTypes, resources…), sin ids ni
 *     archivos repetidos.
 *  2. Cada `filename` existe, exporta getStreams y (si declara subtitles)
 *     getSubtitles, y es un bundle autocontenido: sin require()/import en
 *     tiempo de ejecución, porque el provider llega como archivo suelto.
 *  3. Nada de APIs que el QuickJS de Nuvio no tiene: atob/btoa, Buffer,
 *     TextDecoder/TextEncoder, AbortController, Headers, process, URL…
 *  4. Nada de async/await en la salida (Hermes lanza SyntaxError).
 *  5. getStreams devuelve un array con la forma esperada cuando el sitio no
 *     responde (nunca lanza).
 *
 * Sale con código 1 si algo falla, así el CI rompe antes de publicar.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const MANIFEST = path.join(ROOT, "manifest.json");

const problems = [];
const notes = [];

function fail(message) {
  problems.push(message);
}

function ok(message) {
  notes.push(message);
}

/** Quita comentarios y literales de cadena para no dar falsos positivos. */
function stripNoise(source) {
  return String(source)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``")
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

const FORBIDDEN = [
  { re: /(^|[^.\w$])atob\s*\(/, name: "atob()", hint: "usa cryptoLib.b64ToUtf8" },
  { re: /(^|[^.\w$])btoa\s*\(/, name: "btoa()", hint: "usa cryptoLib.utf8ToB64" },
  { re: /(^|[^.\w$])Buffer\b/, name: "Buffer", hint: "no existe en QuickJS" },
  { re: /\bTextDecoder\b/, name: "TextDecoder", hint: "no existe en QuickJS" },
  { re: /\bTextEncoder\b/, name: "TextEncoder", hint: "no existe en QuickJS" },
  { re: /\bAbortController\b/, name: "AbortController", hint: "usa core.withTimeout" },
  { re: /\bAbortSignal\b/, name: "AbortSignal", hint: "usa core.withTimeout" },
  { re: /\bnew\s+Headers\b/, name: "Headers", hint: "no existe en QuickJS" },
  { re: /(^|[^.\w$])process\b/, name: "process", hint: "no existe en QuickJS" },
  { re: /(^|[^.\w$])globalThis\b/, name: "globalThis", hint: "no garantizado" },
  { re: /(^|[^.\w$])require\s*\(/, name: "require() en runtime", hint: "el bundle debe ser autocontenido" },
  { re: /\bimport\s*\(/, name: "import() dinámico", hint: "no está permitido" },
  { re: /\.normalize\s*\(\s*["']NF[DKC]/, name: 'String.normalize("NF*")', hint: "usa core.normalize" },
  { re: /\bwhile\s*\(\s*true\s*\)/, name: "bucle infinito", hint: "bloquea el sandbox" },
];

function checkManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    fail("manifest.json: la raíz debe ser un objeto (Nuvio rechaza un array: \"Expected start of the object '{' but had '['\")");
    return [];
  }
  if (!manifest.name) fail("manifest.json: falta name");
  if (!manifest.version) fail("manifest.json: falta version");
  if (!Array.isArray(manifest.scrapers) || !manifest.scrapers.length) {
    fail("manifest.json: scrapers debe ser un array con al menos un provider");
    return [];
  }

  const ids = new Set();
  const files = new Set();
  for (const [index, scraper] of manifest.scrapers.entries()) {
    const label = `manifest.json scrapers[${index}] (${scraper && scraper.id ? scraper.id : "sin id"})`;
    if (!scraper || typeof scraper !== "object") {
      fail(`${label}: no es un objeto`);
      continue;
    }
    for (const field of ["id", "name", "filename", "description", "version"]) {
      if (!scraper[field] || typeof scraper[field] !== "string") fail(`${label}: falta ${field}`);
    }
    if (scraper.id) {
      if (ids.has(scraper.id)) fail(`${label}: id repetido`);
      ids.add(scraper.id);
    }
    if (scraper.filename) {
      if (files.has(scraper.filename)) fail(`${label}: filename repetido (${scraper.filename})`);
      files.add(scraper.filename);
      if (!/^providers\/[a-z0-9._-]+\.js$/i.test(scraper.filename)) {
        fail(`${label}: filename debe ser providers/<id>.js (es ${scraper.filename})`);
      }
      if (!fs.existsSync(path.join(ROOT, scraper.filename))) {
        fail(`${label}: no existe ${scraper.filename} ¿corriste npm run build?`);
      }
    }
    if (!Array.isArray(scraper.supportedTypes) || !scraper.supportedTypes.length) {
      fail(`${label}: suggestedTypes vacío`);
    } else if (scraper.supportedTypes.some((t) => t !== "movie" && t !== "tv")) {
      fail(`${label}: supportedTypes solo admite "movie" y "tv"`);
    }
    if (scraper.resources && !Array.isArray(scraper.resources)) {
      fail(`${label}: resources debe ser un array`);
    }
  }
  ok(`${manifest.scrapers.length} providers en el manifest`);
  return manifest.scrapers;
}

function checkBundle(scraper) {
  const file = path.join(ROOT, scraper.filename);
  if (!fs.existsSync(file)) return;
  const source = fs.readFileSync(file, "utf8");
  const clean = stripNoise(source);
  const where = scraper.filename;

  for (const rule of FORBIDDEN) {
    const match = clean.match(rule.re);
    if (match) {
      // Las reglas de require() solo importan si no son del envoltorio del build.
      fail(`${where}: usa ${rule.name} (${rule.hint})`);
    }
  }

  if (/(^|[^\w$])async\s+function/.test(clean) || /\bawait\b/.test(clean)) {
    fail(`${where}: quedó async/await en la salida (Hermes lanza "SyntaxError: async functions are unsupported")`);
  }

  let plugin;
  try {
    plugin = require(file);
  } catch (err) {
    fail(`${where}: no se puede cargar (${err.message})`);
    return;
  }
  if (typeof plugin.getStreams !== "function") fail(`${where}: falta getStreams`);
  const wantsSubs = (scraper.resources || []).indexOf("subtitles") !== -1;
  if (wantsSubs && typeof plugin.getSubtitles !== "function") {
    fail(`${where}: declara subtitles pero falta getSubtitles`);
  }
  if (typeof plugin.getStreams === "function") {
    const arity = plugin.getStreams.length;
    if (arity < 2) fail(`${where}: getStreams debe aceptar (tmdbId, mediaType, season, episode)`);
  }
}

/**
 * Cabeceras de reproducción: es lo que recibe el reproductor y lo que decide
 * el 403. Con un fetch simulado se comprueba que, para cualquier URL de CDN,
 * nunca sale un Referer hacia vimeos/vimeus y que un stream HLS sin extensión
 * (`/hls2/…/index-v1-a1`) NO se emite como `mp4` (la app lo abriría como MP4 y
 * el CDN respondería 403/404).
 */
function checkPlaybackHeaders() {
  const core = require(path.join(ROOT, "lib", "core.js"));
  const cases = [
    [
      "https://s12.vimeos.net/hls2/abc/_h/index-v1-a1.m3u8",
      { Referer: "https://cuevanas3.pro/", Origin: "https://cuevanas3.pro", "X-XVS-Playback": "abc" },
      (h) => !h.Referer && !h.Origin && h["X-XVS-Playback"] === "abc",
      "vimeos rechaza Referer/Origin y exige X-XVS-Playback",
    ],
    [
      "https://s12.vimeos.net/hls2/abc/_h/index-v1-a1.m3u8",
      { Referer: "https://videoapp.mov/" },
      (h) => !h.Referer && h["User-Agent"],
      "vimeos nunca lleva Referer",
    ],
    [
      "https://dintezuvio.com/e/abc/index-v1-a1.m3u8",
      { "User-Agent": "UA-embed" },
      (h) => !h.Referer && h["User-Agent"] === "UA-embed",
      "VidHide/StreamWish exigen Referer y un solo User-Agent",
    ],
  ];
  for (const [url, headers, assertFn, why] of cases) {
    let out;
    try {
      out = core.playbackHeaders(url, headers);
    } catch (err) {
      fail(`core.playbackHeaders lanzó con ${url}: ${err.message}`);
      continue;
    }
    if (!assertFn(out)) fail(`core.playbackHeaders(${url}) no cumple: ${why} -> ${JSON.stringify(out)}`);
  }

  // Caso que provocaba 403 al reproducir: manifiesto HLS sin extensión.
  const stream = core.makeStream("P", "t", "https://s1.vimeos.net/hls2/a/_h/index-v1-a1", "1080p", {}, "p");
  if (stream.type !== "m3u8") {
    fail(`makeStream no reconoce HLS sin extensión (emitió type=${stream.type}): el CDN responde 403/404 al reproductor`);
  }
  ok("cabeceras de reproducción (Referer por CDN, un solo User-Agent, HLS sin extensión)");
}

/** Llama a getStreams sin red: fetch devuelve 404 vacío y debe resolver []. */
async function checkOfflineFallback(scrapers) {
  const realFetch = global.fetch;
  global.fetch = async () => ({
    ok: false,
    status: 404,
    url: "",
    headers: { get: () => null },
    text: async () => "",
  });
  try {
    for (const scraper of scrapers) {
      const file = path.join(ROOT, scraper.filename);
      if (!fs.existsSync(file)) continue;
      delete require.cache[require.resolve(file)];
      let plugin;
      try {
        plugin = require(file);
      } catch (err) {
        continue; // ya se reportó arriba
      }
      if (typeof plugin.getStreams !== "function") continue;
      try {
        const streams = await plugin.getStreams("550", "movie");
        if (!Array.isArray(streams)) {
          fail(`${scraper.filename}: getStreams no devolvió un array con el sitio caído`);
        } else if (streams.length) {
          fail(`${scraper.filename}: devolvió ${streams.length} streams sin red ni respuesta`);
        }
      } catch (err) {
        fail(`${scraper.filename}: getStreams lanzó con el sitio caído (${err.message})`);
      }
      // Serie: no debe lanzar tampoco.
      try {
        const streams = await plugin.getStreams("1399", "tv", 1, 1);
        if (!Array.isArray(streams)) fail(`${scraper.filename}: getStreams(tv) no devolvió un array`);
      } catch (err) {
        fail(`${scraper.filename}: getStreams(tv) lanzó (${err.message})`);
      }
    }
  } finally {
    global.fetch = realFetch;
  }
}

(async () => {
  console.log("Validando el paquete de providers de Nuvio…\n");
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
  } catch (err) {
    fail(`manifest.json no es JSON válido: ${err.message}`);
  }

  const scrapers = manifest ? checkManifest(manifest) : [];
  if (scrapers.length) {
    for (const scraper of scrapers) checkBundle(scraper);
    await checkOfflineFallback(scrapers);
  }
  checkPlaybackHeaders();

  for (const note of notes) console.log(`  ✔ ${note}`);
  if (problems.length) {
    console.error("");
    for (const problem of problems) console.error(`  ✖ ${problem}`);
    console.error(`\n${problems.length} problema(s).`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${scrapers.length} providers válidos · manifest OK`);
})();
