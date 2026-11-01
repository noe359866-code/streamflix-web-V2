#!/usr/bin/env node
/**
 * Reconocimiento en vivo de FreePelis (https://freepelis.com).
 *
 *   node scripts/probe-freepelis.js
 *
 * El HTML del sitio va minificado en UNA sola línea, así que en vez de
 * imprimir líneas se extraen atributos, scripts inline y ventanas de contexto
 * alrededor de las palabras del reproductor. Es informativo: no bloquea CI.
 */
'use strict';

const BASE = process.env.FREEPELIS_BASE || 'https://freepelis.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const URLS = [
  `${BASE}/pelicula/parasite_E434497/?vod=1080p`,
  `${BASE}/serie/breaking-bad_U1396/temporada/1/capitulo/1/?vod=1080p`,
  `${BASE}/serie/breaking-bad_U1396/?vod=1080p`,
  `${BASE}/pelicula/una-historia-de-derry_EaE4499/`,
  `${BASE}/?s=parasite`,
  `${BASE}/pelisplus/js/app.min.page.js`,
];

const CONTEXT = /(player|videojs|video-js|<video|<source|m3u8|hls|iframe|data-url|data-id|data-tipo|ajax|fetch\(|\/api\/|vod|episodio|capitulo|temporada|tmdb|imdb|embed|stream|\.php)/i;

async function get(url) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(20000),
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'es-MX,es;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,*/*',
        Referer: `${BASE}/`,
      },
    });
    return { status: res.status, url: res.url, text: await res.text() };
  } catch (e) {
    return { status: 0, url, text: '', error: e.message };
  }
}

/** Ventanas de texto alrededor de cada coincidencia, sin repetir solapes. */
function windows(text, re, max = 18, span = 110) {
  const out = [];
  let last = -1;
  const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let m;
  while ((m = rx.exec(text)) !== null && out.length < max) {
    if (m.index < last + 40) continue;
    last = m.index;
    out.push(text.slice(Math.max(0, m.index - span), m.index + span).replace(/\s+/g, ' '));
  }
  return out;
}

(async () => {
  console.log(`FreePelis · reconocimiento HTML (contexto) · ${BASE}\n`);
  for (const url of URLS) {
    const r = await get(url);
    console.log(`\n===== ${url}\n  -> ${r.status} ${r.url} (${r.text.length} bytes) ${r.error || ''}`);
    if (!r.text) continue;
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.text) || [])[1];
    console.log(`  title: ${String(title || '').replace(/\s+/g, ' ').trim().slice(0, 130)}`);
    // Atributos con URLs o IDs interesantes.
    const attrs = [...r.text.matchAll(/([a-z-]+)\s*=\s*["']([^"']{1,220})["']/gi)]
      .map(m => `${m[1]}=${m[2]}`)
      .filter(a => /(https?:|\/\/|\/ajax|\/api|\.php|\?vod|m3u8|embed|player|data-id|data-tipo|data-url|data-name)/i.test(a));
    console.log(`  atributos (${attrs.length}):`);
    [...new Set(attrs)].slice(0, 18).forEach(a => console.log('    · ' + a.slice(0, 200)));
    // Scripts inline con lógica de reproductor.
    const inline = [...r.text.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
      .map(m => m[1].trim())
      .filter(s => s.length > 20 && CONTEXT.test(s));
    console.log(`  scripts inline relevantes (${inline.length}):`);
    inline.slice(0, 4).forEach(s => console.log('    · ' + s.replace(/\s+/g, ' ').slice(0, 700)));
    // Contexto de las palabras clave.
    console.log('  contexto:');
    windows(r.text, CONTEXT, 16).forEach(w => console.log('    ~ ' + w.slice(0, 240)));
    const m3u8 = [...new Set([...r.text.matchAll(/https?:\/\/[^\s"'<>]+?\.m3u8[^\s"'<>]*/gi)].map(m => m[0]))];
    console.log('  m3u8: ' + m3u8.slice(0, 5).join(' , '));
  }
  console.log('\nFin del reconocimiento.');
})();
