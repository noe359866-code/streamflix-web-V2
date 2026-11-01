#!/usr/bin/env node
/**
 * Reconocimiento en vivo de FreePelis (https://freepelis.com).
 *
 *   node scripts/probe-freepelis.js
 *
 * Imprime el HTML REAL de unas cuantas páginas: buscador, ficha de película,
 * ficha de serie, episodio y la variante `?vod=1080p`. Sirve para descubrir
 * dónde están los `data-url` de los servidores y cómo se codifican los IDs.
 * Es informativo: no bloquea el workflow ni emite streams.
 */
'use strict';

const BASE = process.env.FREEPELIS_BASE || 'https://freepelis.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const URLS = [
  `${BASE}/`,
  `${BASE}/?s=parasite`,
  `${BASE}/?s=parasite&page=2`,
  `${BASE}/pelicula/parasite_E434497/`,
  `${BASE}/pelicula/parasite_E434497/?vod=1080p`,
  `${BASE}/pelicula/una-historia-de-derry_EaE4499/?vod=1080p`,
  `${BASE}/serie/breaking-bad_U1396/`,
  `${BASE}/serie/breaking-bad_U1396/temporada/1/capitulo/1/`,
  `${BASE}/serie/breaking-bad_U1396/temporada-1/episodio-1/`,
  `${BASE}/pelicula/x_U496243/`,
  `${BASE}/pelicula/x_496243/`,
];

const KEYWORDS = /data-url|data-id|data-tipo|data-name|iframe|player|m3u8|embed|ajax|capitulo|episodio|temporada|vod|tmdb|imdb_id|<script/i;

async function get(url) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(20000),
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'es-MX,es;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    const text = await res.text();
    return { status: res.status, url: res.url, text };
  } catch (e) {
    return { status: 0, url, text: '', error: e.message };
  }
}

function snippet(text, re, max = 6) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (re.test(line)) {
      out.push(line.trim().slice(0, 320));
      if (out.length >= max) break;
    }
  }
  return out;
}

(async () => {
  console.log(`FreePelis · reconocimiento HTML · ${BASE}\n`);
  for (const url of URLS) {
    const r = await get(url);
    console.log(`\n===== ${url}\n  -> ${r.status} ${r.url} (${r.text.length} bytes) ${r.error || ''}`);
    if (!r.text) continue;
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.text) || [])[1];
    console.log(`  title: ${String(title || '').replace(/\s+/g, ' ').trim().slice(0, 140)}`);
    const lines = snippet(r.text, KEYWORDS, 14);
    lines.forEach(l => console.log('  | ' + l));
    // Enlaces internos interesantes (rutas de player / episodios).
    const hrefs = [...r.text.matchAll(/href=["']([^"']+)["']/gi)]
      .map(m => m[1])
      .filter(h => /player|embed|vod|temporada|capitulo|episodio|ajax/i.test(h));
    console.log('  hrefs: ' + [...new Set(hrefs)].slice(0, 12).join(' , '));
    const scripts = [...r.text.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map(m => m[1]);
    console.log('  scripts: ' + [...new Set(scripts)].slice(0, 12).join(' , '));
    const m3u8 = [...new Set([...r.text.matchAll(/https?:\/\/[^\s"'<>]+?\.m3u8[^\s"'<>]*/gi)].map(m => m[0]))];
    console.log('  m3u8: ' + m3u8.slice(0, 5).join(' , '));
  }
  console.log('\nFin del reconocimiento.');
})();
