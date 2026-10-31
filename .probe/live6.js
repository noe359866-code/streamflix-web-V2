'use strict';

/** Diagnóstico 6: ¿hay sitemap / índice completo en Latanime? */

const fs = require('fs');
const { getPage } = require('../stremio-kdramahls/lib/http');

const out = [];
const clip = (s, n = 400) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

async function get(name, url) {
  try {
    const p = await getPage(url, { referer: 'https://latanime.org/', timeoutMs: 20000 });
    const body = p.body || '';
    out.push({
      name,
      status: p.status,
      len: body.length,
      first: clip(body, 300),
      urls: (body.match(/<loc>([^<]+)<\/loc>/g) || []).length,
      animeUrls: (body.match(/latanime\.org\/(anime|ver)\/[^<\s"]+/g) || []).slice(0, 8),
      hasNaruto: /naruto/i.test(body),
      naruto: (/naruto/i.test(body) ? clip(body.slice(Math.max(0, body.search(/naruto/i) - 120), body.search(/naruto/i) + 200)) : ''),
    });
  } catch (e) {
    out.push({ name, status: e.status, error: e.message.slice(0, 120) });
  }
}

(async () => {
  await get('robots', 'https://latanime.org/robots.txt');
  await get('sitemap.xml', 'https://latanime.org/sitemap.xml');
  await get('sitemap_index', 'https://latanime.org/sitemap_index.xml');
  await get('sitemap-animes', 'https://latanime.org/sitemap-animes.xml');
  await get('letra n p6', 'https://latanime.org/animes?letra=n&p=6');
  await get('letra n p12', 'https://latanime.org/animes?letra=n&p=12');
  await get('animes todos', 'https://latanime.org/animes');
  await get('buscar alt', 'https://latanime.org/buscar?q=naruto&p=1');

  fs.writeFileSync(process.argv[2] || '/tmp/live6.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/live6.json', JSON.stringify({ fatal: e.message, out }, null, 1));
});
