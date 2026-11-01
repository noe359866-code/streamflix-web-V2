#!/usr/bin/env node
'use strict';

/**
 * Sonda de reconocimiento de CineHax (solo diagnóstico, no se usa en runtime).
 * Imprime las rutas, los `data-url` de los servidores y qué HLS se puede sacar.
 */

const { getPageFallback } = require('../lib/http');
const imdb = require('../lib/imdb');

const BASE = 'https://cinehax.com';
const PLAYERS = [
  'https://unlimplay.com/f/embed/movie/496243',
  'https://api.moviemaster.lat/e/movie/496243?skin=minimal&autoplay=1',
  'https://videoapi.la/e/movie/496243?autoplay=1',
  'https://videoapp.mov/e/movie/496243',
];

function hits(body) {
  const out = [];
  const pats = [
    ['EMBEDS', /const\s+EMBEDS\s*=/gi],
    ['m3u8', /https?:\\?\/\\?\/[^"'\s<>]+\.m3u8[^"'\s<>]*/gi],
    ['iframe', /<iframe[^>]{0,180}/gi],
    ['file:', /["'](?:file|src|url)["']\s*:\s*["']https?:[^"']+/gi],
    ['data-url', /data-url=["'][^"']+/gi],
    ['unlimplay', /https?:\/\/[^"'\s]*unlimplay[^"'\s]*/gi],
  ];
  for (const [name, re] of pats) {
    const m = body.match(re) || [];
    if (m.length) out.push(`  ${name}: ${m.length} → ${m.slice(0, 4).map((x) => x.slice(0, 200)).join(' | ')}`);
  }
  return out;
}

async function inspect(url, opts = {}) {
  console.log(`\n=== ${url} ===`);
  try {
    const page = await getPageFallback(url, { timeoutMs: 15000, referer: `${BASE}/`, ...opts });
    const body = page.body || '';
    console.log(`HTTP ${page.status || 200} · ${body.length} bytes · final=${page.url || url}${page.via ? ` · via=${page.via}` : ''}`);
    hits(body).forEach((l) => console.log(l));
    if (opts.dump) console.log(`  INICIO: ${body.slice(0, 1200).replace(/\s+/g, ' ')}`);
    return { body, url: page.url || url };
  } catch (e) {
    console.log(`  ERROR: ${e.message}`);
    return null;
  }
}

(async () => {
  const movie = await inspect(`${BASE}/watch/?type=movie&id=496243`);
  if (movie) {
    const urls = [...movie.body.matchAll(/data-url=["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
    console.log(`\ndata-url completos (${urls.length}):`);
    urls.forEach((u) => console.log(`  ${u}`));
    for (const u of urls.slice(0, 6)) {
      // eslint-disable-next-line no-await-in-loop
      await inspect(u, { dump: /unlimplay/.test(u) });
    }
  }
  for (const u of PLAYERS.slice(1)) {
    // eslint-disable-next-line no-await-in-loop
    await inspect(u, { dump: false });
  }

  // TMDB id real de Vincenzo, sacado de Cinemeta por el propio addon.
  let tvId = '1396';
  try {
    const info = await imdb.getTitleInfo({ imdbId: 'tt13433812', type: 'series' });
    tvId = info.tmdbId || tvId;
    console.log(`\nCinemeta: tt13433812 → TMDB ${tvId} (${info.name})`);
  } catch (e) {
    console.log(`\nCinemeta falló: ${e.message}; uso TMDB ${tvId}`);
  }
  await inspect(`${BASE}/watch/?type=tv&id=${tvId}&season=1&episode=3`);
  await inspect(`${BASE}/serie/${tvId}/temporada-1/episodio-3/`);
  await inspect(`${BASE}/buscar/?q=vincenzo`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(2); });
