#!/usr/bin/env node
/**
 * dev/debug-vimeos.js — diagnóstico TEMPORAL (v3).
 *
 * v2 confirmó: el grant de vimeos apunta a un shard (`s10.vimeos.net`) y el
 * plugin lo reescribe a `vimeos.net` -> 403. Con el host original + credential
 * + User-Agent -> 200 #EXTM3U.
 *
 * v3 mira el caso de serie (donde salió `s11.vimeos.net` y "fetch failed") y
 * saca el grant completo de cualquier cuerpo de la traza.
 */
const dns = require("dns").promises;

const cases = [
  ["videoapp", "1399", "tv"],
  ["videoapp", "550", "movie"],
  ["cuevana", "1399", "tv"],
];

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

/** Todos los pares credential+url que aparezcan en un texto (HTML o JSON). */
function extractGrants(text) {
  const out = [];
  const re = /\{[^{}]*"credential"\s*:\s*"([0-9a-f]{64})"[^{}]*\}/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const blob = m[0];
    const url = (blob.match(/"url"\s*:\s*"([^"]+)"/i) || [])[1];
    out.push({ credential: m[1], url: url ? url.replace(/\\\//g, "/") : "", raw: blob.slice(0, 220) });
  }
  // Formato JSON sin credential pero con m3u8 (modo antiguo).
  if (!out.length) {
    const any = text.match(/https?:\/\/[^"'\s]*\.m3u8[^"'\s]*/g);
    if (any) for (const u of any.slice(0, 2)) out.push({ credential: "", url: u, raw: "(sin credential)" });
  }
  return out;
}

async function probe(url, headers, label) {
  try {
    const res = await realFetch(url, { headers: headers, redirect: "follow" });
    const body = await res.text();
    const hls = body.indexOf("#EXTM3U") !== -1;
    console.log(`  · ${label}\n      -> HTTP ${res.status}${hls ? " · ✅ #EXTM3U" : ""} · ${body.length}b`);
    return res.status;
  } catch (e) {
    console.log(`  · ${label}\n      -> ❌ ${e.message}`);
    return 0;
  }
}

(async () => {
  for (const [id, tmdb, type] of cases) {
    console.log("=".repeat(72));
    console.log(`### ${id} · ${type} ${tmdb}`);
    trace.length = 0;
    bodies.clear();
    let streams = [];
    try {
      const extra = type === "tv" ? ["1", "1"] : [];
      streams = (await require(`../providers/${id}.js`).getStreams(tmdb, type, ...extra)) || [];
    } catch (e) {
      console.log(`getStreams lanzó: ${e.message}`);
    }

    const seen = [];
    for (const t of trace) {
      const text = bodies.get(t.url) || "";
      for (const g of extractGrants(text)) seen.push({ from: t.url, g: g });
    }
    console.log(`grants encontrados: ${seen.length}`);
    for (const s of seen.slice(0, 4)) {
      console.log(`  desde ${s.from.slice(0, 100)}`);
      console.log(`    url: ${s.g.url}`);
      console.log(`    credential: ${s.g.credential}`);
    }

    console.log("streams que emite el plugin:");
    for (const s of streams) console.log(`  · ${s.name} | ${s.url}`);

    const first = seen[0] && seen[0].g;
    if (first && first.url) {
      const host = first.url.replace(/^https:\/\/([^/]+).*$/, "$1");
      try {
        const addr = await dns.lookup(host);
        console.log(`DNS ${host}: ${JSON.stringify(addr)}`);
      } catch (e) {
        console.log(`DNS ${host}: ❌ ${e.code || e.message}`);
      }
      const noRef = { "X-XVS-Playback": first.credential, "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131 Mobile" };
      console.log("grant original:");
      await probe(first.url, noRef, `host del grant (${host}) + credential + UA`);
      console.log("variantes de host:");
      await probe(first.url.replace(/^https:\/\/[^/]+/, "https://vimeos.net"), noRef, "host vimeos.net + credential + UA");
      const srv = (first.url.match(/[?&]srv=(s\d+)/i) || [])[1];
      if (srv) {
        const shard = first.url.replace(/^https:\/\/[^/]+/, "https://" + srv.toLowerCase() + ".vimeos.net");
        const shardHost = srv.toLowerCase() + ".vimeos.net";
        try {
          const a = await dns.lookup(shardHost);
          console.log(`DNS ${shardHost}: ${JSON.stringify(a)}`);
        } catch (e) {
          console.log(`DNS ${shardHost}: ❌ ${e.code || e.message}`);
        }
        await probe(shard, noRef, `host ${shardHost} (srv=${srv}) + credential + UA`);
      }
    }
    if (streams[0]) await probe(streams[0].url, streams[0].headers, "URL emitida por el plugin");
    console.log("");
  }
  console.log("fin");
})();
