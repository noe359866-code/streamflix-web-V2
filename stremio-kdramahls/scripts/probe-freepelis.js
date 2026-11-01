#!/usr/bin/env node
/**
 * Reconocimiento en vivo de FreePelis (https://freepelis.com).
 *
 *   node scripts/probe-freepelis.js
 *
 * Comprueba cabeceras, todos los enlaces de la ficha, las variantes del
 * reproductor y la API de autocompletado. Es informativo: no bloquea CI.
 */
'use strict';

const BASE = process.env.FREEPELIS_BASE || 'https://freepelis.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PAGES = [
  `${BASE}/pelicula/parasite_E434497/`,
  `${BASE}/pelicula/parasite_E434497/?vod=1080p`,
  `${BASE}/pelicula/parasite_E434497/?vod=720p`,
  `${BASE}/pelicula/parasite_E434497/?vod=`,
  `${BASE}/serie/breaking-bad_U1396/temporada/1/capitulo/1/?vod=1080p`,
  `${BASE}/searching/?q=parasite&limit=5&offset=0`,
];

async function get(url, extra = {}) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(20000),
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'es-MX,es;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/json,*/*',
        Referer: `${BASE}/`,
        ...extra,
      },
    });
    return {
      status: res.status, url: res.url, text: await res.text(),
      headers: {
        ct: res.headers.get('content-type'),
        xfo: res.headers.get('x-frame-options'),
        csp: (res.headers.get('content-security-policy') || '').slice(0, 160),
      },
    };
  } catch (e) {
    return { status: 0, url, text: '', error: e.message, headers: {} };
  }
}

(async () => {
  console.log(`FreePelis · reconocimiento de enlaces y cabeceras · ${BASE}\n`);
  for (const url of PAGES) {
    const r = await get(url, url.includes('/searching/') ? { Accept: 'application/json' } : {});
    console.log(`\n===== ${url}\n  -> ${r.status} ${r.url} (${r.text.length} bytes) ${r.error || ''} ${JSON.stringify(r.headers)}`);
    if (!r.text) continue;
    if (url.includes('/searching/')) {
      console.log('  JSON/HTML: ' + r.text.replace(/\s+/g, ' ').slice(0, 500));
      continue;
    }
    const hrefs = [...new Set([...r.text.matchAll(/href\s*=\s*["']?([^"'\s>]+)/gi)].map(m => m[1]))]
      .filter(h => !/^#|^data:|\.css|\.png|\.jpg|\.ico|\.svg|\.js|image\.tmdb/i.test(h));
    console.log(`  hrefs (${hrefs.length}): ` + hrefs.slice(0, 30).join(' , '));
    const sources = [...new Set([...r.text.matchAll(/(?:src|data-url|data-src)\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]))]
      .filter(u => /https?:|\/\/|\/videos\/|\.mp4|\.m3u8|embed|player/i.test(u));
    console.log(`  sources (${sources.length}): ` + sources.slice(0, 14).map(u => u.slice(0, 130)).join(' , '));
    const inline = [...r.text.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
      .map(m => m[1].trim())
      .filter(s => /player\.src|videojs|m3u8|mp4|mdlregister|pausetime/i.test(s));
    inline.slice(0, 3).forEach(s => console.log('  script: ' + s.replace(/\s+/g, ' ').slice(0, 400)));
    console.log('  m3u8: ' + [...new Set([...r.text.matchAll(/https?:\/\/[^\s"'<>]+?\.m3u8[^\s"'<>]*/gi)].map(m => m[0]))].slice(0, 5).join(' , '));
    console.log('  data-url: ' + [...new Set([...r.text.matchAll(/data-url\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]))].slice(0, 6).join(' , '));
  }
  console.log('\nFin del reconocimiento.');
})();
