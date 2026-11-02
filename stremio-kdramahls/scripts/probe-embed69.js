#!/usr/bin/env node
'use strict';

// Mismo proxy saliente que el addon (si HYDRA_PROXY_URL está configurado).
require('../lib/proxy').installProxy();

/**
 * Sonda en vivo del proveedor Embed69 (no se ejecuta en los tests unitarios).
 *
 *   npm run probe:embed69
 *
 * Llama directamente a lib/embed69.js con dos IDs conocidos e imprime el
 * diagnóstico de las páginas, los embeds encontrados y los HLS resueltos.
 * Sale con 0 si al menos un caso devuelve streams.
 */

const e69 = require('../lib/embed69');
const { parseImdbId } = require('../lib/imdb');

const CASES = [
  { id: 'tt6751668', label: 'Parasite (película)' },
  { id: 'tt13433812:1:3', label: 'Vincenzo T1E3' },
];

(async () => {
  let total = 0;
  for (const c of CASES) {
    const parsed = parseImdbId(c.id);
    if (!parsed) { console.log(`ID inválido: ${c.id}`); continue; }
    const t0 = Date.now();
    // eslint-disable-next-line no-await-in-loop
    const streams = await e69.getStreams({
      imdbId: parsed.imdbId,
      movie: !parsed.isEpisode,
      season: parsed.season || 1,
      episode: parsed.episode || 1,
      probe: true,
    });
    total += streams.length;
    console.log(`\n${c.label} (${c.id}) → ${streams.length} HLS en ${Date.now() - t0} ms`);
    console.log(JSON.stringify(streams.diag || {}, null, 2));
    streams.slice(0, 3).forEach((s) => {
      console.log(`  ${s.quality || '?'} · ${s.server || '?'} · ${s.audio || '?'} · ${String(s.url).slice(0, 120)}`);
    });
  }
  console.log(`\nTotal: ${total} streams`);
  process.exit(total ? 0 : 1);
})().catch((e) => {
  console.error('Fallo la sonda:', e.message);
  process.exit(2);
});
