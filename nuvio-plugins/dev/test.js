#!/usr/bin/env node
/**
 * dev/test.js — prueba los providers desde la compu (no dentro de Nuvio).
 *
 *   node dev/test.js --provider=flixlatam --id=550 --type=movie
 *   node dev/test.js --provider=pelisjuanita --id=1399 --type=tv --season=1 --episode=1
 *   node dev/test.js --all --id=1399 --type=tv --season=1 --episode=1
 *   node dev/test.js --provider=videoapp --id=550 --probe
 *   node dev/test.js --provider=cuevana --id=1399 --type=tv --season=1 --episode=1 --subs
 *
 * --probe pide la primera URL con Range para comprobar que el CDN responde.
 * --subs  llama también a getSubtitles(type, "tmdb:<id>", {...}).
 */

const path = require("path");

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : fallback;
};
const has = (name) => args.includes(`--${name}`);

// Mantén la prueba en vivo alineada con el manifiesto: si se agrega un
// provider activo, queda incluido automáticamente sin duplicar su ID aquí.
const PROVIDERS = require("../manifest.json").scrapers
  .filter((scraper) => scraper.enabled !== false)
  .map((scraper) => scraper.id);
const only = opt("provider", null);
const runAll = has("all") || !only;
const tmdbId = opt("id", "550");
const mediaType = opt("type", "movie") === "tv" ? "tv" : "movie";
const season = mediaType === "tv" ? Number(opt("season", "1")) : null;
const episode = mediaType === "tv" ? Number(opt("episode", "1")) : null;

async function probe(url, headers) {
  try {
    const res = await fetch(url, {
      headers: { ...headers, Range: "bytes=0-2048" },
      redirect: "follow",
    });
    const body = await res.text();
    const ok = res.status < 400 || res.status === 416;
    const isHls = body.includes("#EXTM3U");
    return `${ok ? "✅" : "⚠️"} HTTP ${res.status}${isHls ? " · #EXTM3U" : body.startsWith("#EXTM3U") ? " · #EXTM3U" : ""}`;
  } catch (e) {
    return `❌ ${e.message}`;
  }
}

async function run(name) {
  const file = path.join(__dirname, "..", "providers", `${name}.js`);
  let provider;
  try {
    provider = require(file);
  } catch (e) {
    console.log(`\n=== ${name}: no se pudo cargar (${e.message}). ¿Corriste "npm run build"?`);
    return { name, ok: false };
  }
  const started = Date.now();
  console.log(`\n=== ${name} · ${mediaType} ${tmdbId}${season ? ` T${season}E${episode}` : ""}`);
  let streams = [];
  try {
    streams = (await provider.getStreams(tmdbId, mediaType, season, episode)) || [];
  } catch (e) {
    console.log(`  ❌ ${e.message}`);
  }
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (!streams.length) {
    console.log(`  (sin streams) · ${elapsed}s`);
    return { name, ok: false, elapsed };
  }
  for (const stream of streams) {
    let line = `  · ${stream.name} | ${stream.title} | ${stream.quality}`;
    if (has("probe")) line += ` | ${await probe(stream.url, stream.headers || {})}`;
    console.log(line);
    console.log(`    ${stream.url.slice(0, 150)}`);
  }
  const withSubs = streams.filter((s) => s.subtitles && s.subtitles.length).length;
  if (withSubs) console.log(`  ${withSubs}/${streams.length} streams con subtítulos adjuntos`);
  if (has("subs") && typeof provider.getSubtitles === "function") {
    const subsStarted = Date.now();
    const list = (await provider.getSubtitles(mediaType === "tv" ? "series" : "movie", `tmdb:${tmdbId}`, {
      tmdbId,
      season,
      episode,
    })) || [];
    const subsElapsed = ((Date.now() - subsStarted) / 1000).toFixed(1);
    for (const sub of list.slice(0, 6)) console.log(`  ¤ ${sub.lang} | ${sub.label} | ${sub.url.slice(0, 110)}`);
    console.log(`  ${list.length} subtítulos · ${subsElapsed}s`);
  }
  console.log(`  ${streams.length} streams · ${elapsed}s`);
  return { name, ok: true, count: streams.length, elapsed };
}

(async () => {
  const targets = runAll ? PROVIDERS : [only];
  const results = [];
  for (const name of targets) {
    results.push(await run(name));
  }
  console.log("\n--- resumen");
  for (const r of results) {
    console.log(`  ${r.ok ? "OK " : "—  "} ${r.name}${r.count ? ` (${r.count})` : ""} ${r.elapsed ? r.elapsed + "s" : ""}`);
  }
  process.exitCode = results.some((r) => r.ok) ? 0 : 1;
})();
