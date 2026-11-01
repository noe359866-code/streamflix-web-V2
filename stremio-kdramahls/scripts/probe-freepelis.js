#!/usr/bin/env node
/**
 * Sonda en vivo de FreePelis (https://freepelis.com).
 *
 *   node scripts/probe-freepelis.js
 *   npm run probe:freepelis
 *
 * Ejercita el proveedor real: busca dos títulos, construye la ficha de
 * película y de episodio, y comprueba qué fuentes aparecen. Hoy no publica
 * `.m3u8`, pero SÍ MP4 directos (reproducibles en Stremio) y se añade además
 * un enlace externo de respaldo. Un HEAD sobre el MP4 informa de su tamaño:
 * ayuda a distinguir un vídeo completo de un clip de muestra.
 *
 * Es informativo (continue-on-error en CI); no recorre el catálogo ni crea
 * cuentas: solo dos búsquedas, dos fichas públicas y dos HEAD.
 */
'use strict';

const fpl = require('../lib/freepelis');

// El buscador del sitio es irregular (a veces devuelve solo series o un
// challenge vacío), así que cada caso prueba varias consultas equivalentes.
const CASES = [
  {
    label: 'Película (búsqueda por título)', movie: true,
    queries: ['colision', 'parasito', 'parasite', 'verity'],
  },
  {
    label: 'Breaking Bad T1E1 (serie)', season: 1, episode: 1,
    queries: ['breaking bad'],
  },
];

(async () => {
  console.log(`FreePelis · sonda del proveedor · ${fpl.base()}\n`);
  let totalHls = 0;
  let totalMp4 = 0;
  let totalExternal = 0;
  for (const c of CASES) {
    try {
      const wanted = c.movie ? 'movie' : 'series';
      let hits = [];
      let hit = null;
      for (const q of c.queries) {
        hits = await fpl.searchShows(q);
        hit = hits.find((h) => h.kind === wanted);
        if (hit) {
          console.log(`  búsqueda: "${q}" → ${hits.length} fichas · ${hits.slice(0, 5).map((h) => `${h.kind}:${h.title}`).join(' | ')}`);
          break;
        }
      }
      // Si el sitio solo devuelve el tipo contrario, se prueba igualmente.
      if (!hit) hit = hits[0];
      if (!hit) {
        console.log(`${c.label}: sin resultados en el buscador`);
        continue;
      }
      if (!hits.some((h) => h.kind === wanted)) {
        console.log(`  búsqueda: ${hits.length} fichas · ${hits.slice(0, 5).map((h) => `${h.kind}:${h.title}`).join(' | ')}`);
      }
      if (hit.kind !== wanted) {
        console.log(`  aviso: sin fichas de ${wanted}; se prueba igualmente la primera (${hit.kind})`);
      }
      const want = c.movie
        ? { movie: true }
        : { season: c.season, episode: c.episode };
      const list = await fpl.getStreams(hit.ref, want, { probe: true });
      const hls = list.filter((r) => r.url && !r.kind);
      const mp4 = list.filter((r) => r.kind === 'video');
      const ext = list.filter((r) => r.kind === 'external');
      totalHls += hls.length;
      totalMp4 += mp4.length;
      totalExternal += ext.length;
      console.log(`${c.label} → ${hls.length} HLS · ${mp4.length} MP4 · ${ext.length} enlace(s) externo(s)`);
      console.log(`  ficha: ${hit.title} · ${hit.ref}`);
      console.log(`  reproductor: ${fpl.playerUrl(hit.ref, want)}`);
      hls.slice(0, 3).forEach((r) => console.log(`  ${r.quality || 'Auto'} · ${r.server} · ${r.url}`));
      for (const r of mp4.slice(0, 3)) {
        console.log(`  MP4 ${r.quality || 'Auto'} · ${r.url}`);
        try {
          const head = await fetch(r.url, { method: 'HEAD', signal: AbortSignal.timeout(10000) });
          const len = Number(head.headers.get('content-length') || 0);
          console.log(`  HEAD → ${head.status} · ${head.headers.get('content-type') || '?'} · ${len ? (len / 1048576).toFixed(2) + ' MB' : 'tamaño desconocido'}`);
        } catch (e) {
          console.log(`  HEAD → ${e.message}`);
        }
      }
      ext.slice(0, 1).forEach((r) => console.log(`  externo: ${r.externalUrl}`));
      const diag = list.diag || {};
      console.log(`  diagnóstico: ${diag.note || 'sin nota'} (MP4 de muestra: ${diag.videos || 0}, embeds: ${diag.embeds || 0})`);
    } catch (e) {
      console.log(`${c.label}: error → ${e.message}`);
    }
  }
  console.log(`\nTotal: ${totalHls} HLS · ${totalMp4} MP4 · ${totalExternal} enlaces externos`);
  console.log('Nota: 0 HLS es lo esperado; los MP4 se entregan como url directa a Stremio.');
  console.log('Si el HEAD da pocos MB, es un clip de muestra: la web de FreePelis corta');
  console.log('la reproducción con su modal de registro. El addon no modifica ese MP4.');
})();
