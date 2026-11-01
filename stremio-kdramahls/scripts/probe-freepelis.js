#!/usr/bin/env node
/**
 * Sonda en vivo de FreePelis (https://freepelis.com).
 *
 *   node scripts/probe-freepelis.js
 *   npm run probe:freepelis
 *
 * Ejercita el proveedor real: busca dos títulos, construye la ficha de
 * película y de episodio, y comprueba si aparece algún `.m3u8`. El resultado
 * esperado hoy es 0 HLS + 1 enlace externo por ficha: el sitio sirve un MP4
 * de muestra con muro de registro y NO publica enlaces directos.
 *
 * Es informativo (continue-on-error en CI); no recorre el catálogo ni crea
 * cuentas: solo dos búsquedas y dos fichas públicas.
 */
'use strict';

const fpl = require('../lib/freepelis');

const CASES = [
  { label: 'Parasite (película)', query: 'parasite', movie: true },
  { label: 'Breaking Bad T1E1 (serie)', query: 'breaking bad', season: 1, episode: 1 },
];

(async () => {
  console.log(`FreePelis · sonda del proveedor · ${fpl.base()}\n`);
  let totalHls = 0;
  let totalExternal = 0;
  for (const c of CASES) {
    try {
      const hits = await fpl.searchShows(c.query);
      const wanted = c.movie ? 'movie' : 'series';
      const hit = hits.find((h) => h.kind === wanted) || hits[0];
      if (!hit) {
        console.log(`${c.label}: sin resultados en el buscador`);
        continue;
      }
      const want = c.movie
        ? { movie: true }
        : { season: c.season, episode: c.episode };
      const list = await fpl.getStreams(hit.ref, want, { probe: true });
      const hls = list.filter((r) => r.url);
      const ext = list.filter((r) => r.kind === 'external');
      totalHls += hls.length;
      totalExternal += ext.length;
      console.log(`${c.label} → ${hls.length} HLS · ${ext.length} enlace(s) externo(s)`);
      console.log(`  ficha: ${hit.title} · ${hit.ref}`);
      console.log(`  reproductor: ${fpl.playerUrl(hit.ref, want)}`);
      hls.slice(0, 3).forEach((r) => console.log(`  ${r.quality || 'Auto'} · ${r.server} · ${r.url}`));
      ext.slice(0, 1).forEach((r) => console.log(`  externo: ${r.externalUrl}`));
      const diag = list.diag || {};
      console.log(`  diagnóstico: ${diag.note || 'sin nota'} (MP4 de muestra: ${diag.videos || 0}, embeds: ${diag.embeds || 0})`);
    } catch (e) {
      console.log(`${c.label}: error → ${e.message}`);
    }
  }
  console.log(`\nTotal: ${totalHls} HLS · ${totalExternal} enlaces externos`);
  console.log('Nota: 0 HLS es el resultado esperado. FreePelis no publica .m3u8;');
  console.log('el addon descarta su MP4 de muestra y ofrece la ficha como enlace externo.');
})();
