#!/usr/bin/env node
/**
 * Sonda en vivo de los tres proveedores nuevos (solo lectura, sin cuentas):
 *
 *   https://www.mundodonghua.com/
 *   https://pelispedia.is/
 *   https://animed23.com/
 *
 * Busca un título por ficha y comprueba cuántos HLS y archivos directos
 * (MP4/MKV/WebM…) entrega cada uno. Es informativo (`continue-on-error` en
 * CI): los sitios pueden estar detrás de Cloudflare para la IP del runner.
 *
 *   node scripts/probe-new-sources.js
 *   npm run probe:new-sources
 */
'use strict';

const mdh = require('../lib/mundodonghua');
const ppd = require('../lib/pelispedia');
const d23 = require('../lib/animed23');
const { isHlsUrl, isMediaUrl } = require('../lib/util');

const CASES = [
  {
    label: 'MundoDonghua · Renegade Immortal E164', mod: mdh,
    queries: ['renegade immortal'], want: { season: 1, episode: 164 },
  },
  {
    label: 'MundoDonghua · Renegade Immortal E1', mod: mdh,
    queries: ['renegade immortal'], want: { season: 1, episode: 1 },
  },
  {
    label: 'Pelispedia · Parasite (película)', mod: ppd,
    queries: ['parasite', 'parasito'], want: { movie: true },
  },
  {
    label: 'AnimeD23 · Dragon Ball Super: Beerus E4', mod: d23,
    queries: ['dragon ball super beerus'], want: { season: 1, episode: 4 },
  },
];

(async () => {
  console.log('Hydra · sonda de proveedores nuevos\n');
  let total = 0;
  for (const c of CASES) {
    try {
      let hits = [];
      for (const q of c.queries) {
        // eslint-disable-next-line no-await-in-loop
        const found = await c.mod.searchShows(q);
        console.log(`  ${c.label}: búsqueda "${q}" → ${found.length} fichas`);
        if (found.length > hits.length) hits = found;
        if (found.length) break;
      }
      if (!hits.length) {
        console.log(`${c.label}: sin resultados\n`);
        continue;
      }
      const list = await c.mod.getStreams(hits[0].ref, c.want, { probe: true });
      const hls = list.filter((r) => isHlsUrl(r.url)).length;
      const files = list.filter((r) => !isHlsUrl(r.url) && isMediaUrl(r.url)).length;
      total += list.length;
      console.log(`${c.label}: ${hls} HLS · ${files} archivos directos · ${list.length} streams`);
      for (const r of list.slice(0, 4)) {
        console.log(`    ${r.quality || 'Auto'} · ${String(r.url).slice(0, 130)}`);
      }
      console.log(`    diag: ${JSON.stringify((list.diag || {}).note || '')}`);
      if (!list.length) console.log(`    detalle: ${JSON.stringify(list.diag || {}).slice(0, 900)}`);
      console.log('');
    } catch (e) {
      console.log(`${c.label}: ERROR ${e.message}\n`);
    }
  }
  console.log(`Total: ${total} streams reproducibles`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
