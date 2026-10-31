'use strict';

/** Diagnóstico 7: qué hay dentro de sitemap.xml de Latanime. */

const fs = require('fs');
const { getPage } = require('../stremio-kdramahls/lib/http');

const out = [];

async function get(name, url) {
  try {
    const p = await getPage(url, { referer: 'https://latanime.org/', timeoutMs: 25000 });
    const body = p.body || '';
    return {
      name,
      status: p.status,
      len: body.length,
      locs: (body.match(/<loc>([^<]+)<\/loc>/g) || []).map((x) => x.replace(/<\/?loc>/g, '')),
      anime: (body.match(/https?:\/\/[^<\s"]+\/anime\/[^<\s"]+/g) || []).length,
      hasNaruto: /naruto/i.test(body),
      naruto: (/naruto/i.test(body) ? body.match(/[^<\s"]*naruto[^<\s"]*/i).slice(0, 5) : []),
      body,
    };
  } catch (e) {
    return { name, status: e.status, error: e.message.slice(0, 120) };
  }
}

(async () => {
  const idx = await get('sitemap.xml', 'https://latanime.org/sitemap.xml');
  out.push({ name: idx.name, status: idx.status, locs: (idx.locs || []).slice(0, 50), len: idx.len });
  for (const loc of (idx.locs || []).slice(0, 6)) {
    // eslint-disable-next-line no-await-in-loop
    const child = await get(loc, loc);
    out.push({
      name: loc,
      status: child.status,
      len: child.len,
      anime: child.anime,
      locs: (child.locs || []).length,
      hasNaruto: child.hasNaruto,
      naruto: child.naruto,
      sample: (child.locs || []).slice(0, 4),
    });
  }

  fs.writeFileSync(process.argv[2] || '/tmp/live7.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/live7.json', JSON.stringify({ fatal: e.message, out }, null, 1));
});
