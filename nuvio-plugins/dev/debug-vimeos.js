#!/usr/bin/env node
/**
 * dev/debug-vimeos.js — diagnóstico TEMPORAL (v2).
 *
 * Sospecha: `normalizeVimeosHost()` reescribe el host del grant
 * (`https://s10.vimeos.net/...`) a `https://vimeos.net/...` y el CDN responde
 * 403 porque el shard real es s10 (el parámetro `srv=direct` NO es un shard).
 *
 * Este script compara el grant ORIGINAL con la URL que emite el plugin.
 */
const dns = require("dns").promises;

const cases = [
  ["videoapp", "550", "movie"],
  ["videoapp", "1399", "tv"],
  ["cuevana", "550", "movie"],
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

function grants(html) {
  const out = [];
  const re = /XVSPlaybackGuard\.create\(\s*(\{[\s\S]*?\})\s*\)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      out.push(JSON.parse(m[1]));
    } catch (e) {
      out.push({ raw: m[1].slice(0, 400) });
    }
  }
  return out;
}

async function probe(url, headers, label) {
  try {
    const res = await realFetch(url, { headers: headers, redirect: "follow" });
    const body = await res.text();
    const hls = body.indexOf("#EXTM3U") !== -1;
    console.log(`  · ${label}\n      -> HTTP ${res.status}${hls ? " · ✅ #EXTM3U" : ""} · ${body.length}b`);
    if (res.status >= 400) console.log(`      cuerpo: ${body.replace(/\s+/g, " ").slice(0, 160)}`);
    return { status: res.status, body: body };
  } catch (e) {
    console.log(`  · ${label}\n      -> ❌ ${e.message}`);
    return { status: 0, body: "" };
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
      const kwargs = type === "tv" ? ["1", "1"] : [];
      streams = (await require(`../providers/${id}.js`).getStreams(tmdb, type, ...kwargs)) || [];
    } catch (e) {
      console.log(`getStreams lanzó: ${e.message}`);
    }

    // Todos los grants vistos en cualquier HTML de la traza.
    const seen = [];
    for (const t of trace) {
      const html = bodies.get(t.url) || "";
      for (const g of grants(html)) if (g && g.url) seen.push({ from: t.url, grant: g });
    }
    console.log(`grants encontrados: ${seen.length}`);
    for (const s of seen) {
      console.log(`  desde ${s.from.slice(0, 90)}`);
      console.log(`    url: ${s.grant.url}`);
      console.log(`    credential: ${s.grant.credential}`);
    }

    console.log("streams que emite el plugin:");
    for (const s of streams) console.log(`  · ${s.name} | ${s.quality} | ${s.url.slice(0, 140)}`);

    const grant = seen[0] && seen[0].grant;
    if (grant) {
      const host = grant.url.replace(/^https:\/\/([^/]+).*$/, "$1");
      console.log(`host del grant: ${host}`);
      try {
        const addr = await dns.lookup(host);
        console.log(`  DNS: ${JSON.stringify(addr)}`);
      } catch (e) {
        console.log(`  DNS: ❌ ${e.code || e.message}`);
      }
      console.log("pruebas sobre el grant ORIGINAL:");
      await probe(grant.url, { "X-XVS-Playback": grant.credential }, "grant.url + credential");
      await probe(
        grant.url,
        { "X-XVS-Playback": grant.credential, "User-Agent": "Mozilla/5.0" },
        "grant.url + credential + UA"
      );
      const rewritten = grant.url.replace(/^https:\/\/[^/]+/, "https://vimeos.net");
      await probe(rewritten, { "X-XVS-Playback": grant.credential }, "grant.url con host vimeos.net (lo que emite el plugin)");
    }
    if (streams[0]) {
      console.log("prueba sobre la URL emitida:");
      await probe(streams[0].url, streams[0].headers, "stream.url + stream.headers");
    }
    console.log("");
  }
  console.log("fin");
})();
