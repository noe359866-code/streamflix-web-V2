#!/usr/bin/env node
/**
 * Reconocimiento de los tres proveedores nuevos (solo lectura, sin cuentas):
 *
 *   https://www.mundodonghua.com/
 *   https://pelispedia.is/
 *   https://animed23.com/
 *
 * Imprime, del HTML REAL, los enlaces a fichas, iframes, atributos data-*,
 * bloques packer desempacados y cualquier URL de vídeo directa. Sirve para
 * escribir los parsers sin adivinar la estructura del sitio.
 *
 *   node scripts/probe-new-sources.js
 *   npm run probe:new-sources
 */
'use strict';

const { getPageFallback } = require('../lib/http');
const { unpackAll } = require('../lib/resolvers');

const URLS = [
  ['mdh · buscador', 'https://www.mundodonghua.com/busquedas/renegade+immortal'],
  ['mdh · reproductor (packer)', 'https://www.mundodonghua.com/ver/renegade-immortal/164'],
  ['ppd · buscador película', 'https://pelispedia.is/?s=parasite'],
  ['ppd · buscador serie', 'https://pelispedia.is/?s=breaking+bad'],
  ['ppd · ficha película', 'https://pelispedia.is/pelicula/parasite/'],
  ['d23 · buscador', 'https://animed23.com/?s=black+clover'],
  ['d23 · ficha anime', 'https://animed23.com/anime/black-clover/'],
  ['d23 · episodio', 'https://animed23.com/capitulo/dragon-ball-super-beerus-ep-4/'],
  ['d23 · container', 'https://animed23.online/container.php?id=D23-F4916499AE1C&open=1'],
];

const LINK = /<a\b([^>]*)>/gi;
const HREF = /\bhref\s*=\s*["']?([^"'\s>]+)["']?/i;
const IFRAME = /<iframe\b([^>]*)>/gi;
const SRC = /\b(?:src|data-src|data-url|data-link|data-player|data-player-url|data-video)\s*=\s*["']([^"']+)["']/gi;
const MEDIA = /https?:\/\/[^\s"'<>]+\.(?:m3u8|mp4|mkv|webm|m4v|avi|mov)(?:[?#][^\s"'<>]*)?/gi;
const SLUG = /"slug"\s*:\s*"([^"]+)"/g;

function uniq(list, max = 40) {
  return [...new Set(list.map(String))].slice(0, max);
}

(async () => {
  for (const [label, url] of URLS) {
    console.log(`\n===== ${label} =====\n${url}`);
    let page;
    try {
      page = await getPageFallback(url, { timeoutMs: 12000, referer: new URL(url).origin + '/' });
    } catch (e) {
      console.log(`ERROR: ${e.message}`);
      continue;
    }
    const html = String(page.body || '');
    console.log(`HTTP ${page.status || '?'} · ${html.length} bytes · ${page.url || url}`);

    const hrefs = [];
    for (const m of html.matchAll(LINK)) {
      const h = HREF.exec(m[1]);
      HREF.lastIndex = 0;
      if (h) hrefs.push(h[1]);
    }
    console.log('HREF relevantes:', uniq(hrefs.filter((h) =>
      /donghua|pelicula|serie|episodio|capitulo|anime|ver\/|container|player|embed|\?s=|busquedas/i.test(h)), 25));

    const frames = [];
    for (const m of html.matchAll(IFRAME)) frames.push(m[1].slice(0, 320));
    console.log('IFRAMES:', frames.slice(0, 8));

    const dataUrls = [];
    for (const m of html.matchAll(SRC)) dataUrls.push(m[1]);
    console.log('SRC/DATA:', uniq(dataUrls.filter((u) => /^https?:|\/\/|\/[^/]/i.test(u)), 25));

    console.log('MEDIA:', uniq(html.match(MEDIA) || [], 20));
    console.log('DATA-PLAYER:', uniq([...html.matchAll(/data-player-(?:url|kind|label)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]), 20));

    const packed = unpackAll(html);
    if (packed.length) {
      console.log(`PACKER: ${packed.length} bloques`);
      for (const [i, text] of packed.entries()) {
        console.log(`  bloque ${i}: ${text.slice(0, 900).replace(/\s+/g, ' ')}`);
        console.log(`  slugs:`, uniq([...text.matchAll(SLUG)].map((m) => m[1]), 10));
        console.log(`  media:`, uniq(text.match(MEDIA) || [], 10));
      }
    } else {
      console.log('PACKER: ninguno');
    }
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
