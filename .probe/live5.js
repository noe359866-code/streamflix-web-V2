'use strict';

/** Diagnóstico 5: por qué el listado por letra no encuentra "naruto". */

const fs = require('fs');
const { getPage } = require('../stremio-kdramahls/lib/http');
const anime = require('../stremio-kdramahls/lib/anime');

const out = [];
const clip = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

async function page(name, url) {
  try {
    const p = await getPage(url, { referer: 'https://latanime.org/', timeoutMs: 20000 });
    const body = p.body || '';
    const anchors = body.match(/href="[^"]*\/anime\/[^"]*"/g) || [];
    out.push({
      name,
      status: p.status,
      len: body.length,
      anchors: anchors.length,
      sample: anchors.slice(0, 5),
      hasNaruto: /naruto/i.test(body),
      narutoCtx: (/naruto/i.test(body) ? clip(body.slice(body.search(/naruto/i) - 200, body.search(/naruto/i) + 300)) : ''),
      parsed: anime.latParseSearch(body, 'https://latanime.org').slice(0, 6).map((h) => `${h.title}|${h.slug}`),
      pagination: (body.match(/href="[^"]*[?&]p=\d+[^"]*"/g) || []).slice(0, 8),
    });
  } catch (e) {
    out.push({ name, error: e.message.slice(0, 120), status: e.status });
  }
}

(async () => {
  await page('letra n', 'https://latanime.org/animes?letra=n');
  await page('letra N p2', 'https://latanime.org/animes?letra=n&p=2');
  await page('letra b', 'https://latanime.org/animes?letra=b');

  const direct = await anime.searchShows('naruto', anime.siteOf('lat')).catch((e) => ({ error: e.message }));
  out.push({ name: 'searchShows naruto', result: Array.isArray(direct) ? direct.map((h) => `${h.title}|${h.slug}`) : direct });

  const black = await anime.searchShows('black clover', anime.siteOf('lat')).catch((e) => ({ error: e.message }));
  out.push({ name: 'searchShows black clover', result: Array.isArray(black) ? black.map((h) => `${h.title}|${h.slug}`) : black });

  fs.writeFileSync(process.argv[2] || '/tmp/live5.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/live5.json', JSON.stringify({ fatal: e.message, out }, null, 1));
});
