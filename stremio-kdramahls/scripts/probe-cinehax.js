#!/usr/bin/env node
'use strict';

/**
 * Sonda de reconocimiento de CineHax (solo diagnóstico, no se usa en runtime).
 * Imprime qué rutas responden y qué patrones aparecen en el HTML crudo.
 */

const { getPageFallback, postForm } = require('../lib/http');

const BASE = 'https://cinehax.com';
const URLS = [
  `${BASE}/watch/?type=movie&id=496243`,
  `${BASE}/ver/?tipo=pelicula&id=496243`,
  `${BASE}/pelicula/496243-parasitos/`,
  `${BASE}/wp-admin/admin-ajax.php?action=tmdb_live_search&query=parasite`,
  `${BASE}/buscar/?q=parasite`,
  `${BASE}/watch/?type=tv&id=13433812&season=1&episode=3`,
];

const PATTERNS = [
  ['data-url', /data-url=["'][^"']+/gi],
  ['EMBEDS', /const\s+EMBEDS\s*=/gi],
  ['nonce', /nonce["']?\s*[:=]\s*["'][^"']+/gi],
  ['admin-ajax', /admin-ajax\.php[^\s"']*/gi],
  ['unlimplay', /https?:\/\/[^"'\s]*unlimplay[^"'\s]*/gi],
  ['videoapp', /https?:\/\/[^"'\s]*videoapp[^"'\s]*/gi],
  ['m3u8', /https?:\\?\/\\?\/[^"'\s]+\.m3u8[^"'\s]*/gi],
  ['iframe', /<iframe[^>]{0,200}/gi],
  ['ver/?tipo', /\/ver\/\?tipo=[^"'\s]+/gi],
  ['cinehax_get_embed', /cinehax_get_embed/gi],
];

async function inspect(url) {
  console.log(`\n=== ${url} ===`);
  try {
    const page = await getPageFallback(url, { timeoutMs: 15000, referer: `${BASE}/` });
    const body = page.body || '';
    console.log(`HTTP ${page.status || 200} · ${body.length} bytes · final=${page.url || url}`);
    for (const [name, re] of PATTERNS) {
      const hits = body.match(re) || [];
      if (hits.length) console.log(`  ${name}: ${hits.length} → ${hits.slice(0, 3).map((x) => x.slice(0, 220)).join(' | ')}`);
    }
    const i = body.indexOf('data-url');
    if (i >= 0) console.log(`  contexto: ${body.slice(Math.max(0, i - 250), i + 450).replace(/\s+/g, ' ')}`);
    return { body, url: page.url || url };
  } catch (e) {
    console.log(`  ERROR: ${e.message}`);
    return null;
  }
}

(async () => {
  let watch = null;
  for (const url of URLS) {
    // eslint-disable-next-line no-await-in-loop
    const r = await inspect(url);
    if (url.includes('/watch/?type=movie')) watch = r;
  }

  if (watch) {
    const embedUrl = (/(?:data-url|href)=["'](https?:\/\/[^"']*(?:unlimplay|embed)[^"']*)["']/i.exec(watch.body) || [])[1];
    if (embedUrl) {
      console.log(`\n=== embed detectado: ${embedUrl.slice(0, 160)} ===`);
      // eslint-disable-next-line no-await-in-loop
      await inspect(embedUrl.replace(/&amp;/g, '&'));
    }
    const nonce = (/nonce["']?\s*[:=]\s*["']([^"']+)["']/i.exec(watch.body) || [])[1];
    if (nonce) {
      console.log(`\n=== AJAX cinehax_get_embed (nonce ${nonce.slice(0, 12)}…) ===`);
      try {
        // eslint-disable-next-line no-await-in-loop
        const res = await postForm(`${BASE}/wp-admin/admin-ajax.php`,
          `action=cinehax_get_embed&nonce=${encodeURIComponent(nonce)}&id=496243&type=pelicula&server=0`,
          { referer: watch.url, timeoutMs: 12000 });
        console.log(`HTTP ${res.status} · ${String(res.text || '').slice(0, 800)}`);
      } catch (e) {
        console.log(`ERROR AJAX: ${e.message}`);
      }
    }
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(2); });
