#!/usr/bin/env node
'use strict';

// Mismo proxy saliente que el addon (si HYDRA_PROXY_URL está configurado).
require('../lib/proxy').installProxy();

/**
 * Sonda en vivo de CineHax (no se ejecuta en los tests unitarios).
 *
 *   npm run probe:cinehax
 *
 * Llama a lib/cinehax.js con una película y un episodio conocidos e imprime el
 * diagnóstico (ficha, servidores, HLS). Sale con 0 si hay al menos un stream.
 */

const cinehax = require('../lib/cinehax');
const imdb = require('../lib/imdb');

(async () => {
  let total = 0;

  {
    const t0 = Date.now();
    // eslint-disable-next-line no-await-in-loop
    const streams = await cinehax.getStreams({ tmdbId: '496243', movie: true, probe: true });
    total += streams.length;
    console.log(`\nParásitos (TMDB 496243, película) → ${streams.length} HLS en ${Date.now() - t0} ms`);
    console.log(JSON.stringify(streams.diag || {}, null, 2));
    streams.slice(0, 4).forEach((s) => console.log(`  ${s.quality || '?'} · ${s.server || '?'} · ${String(s.url).slice(0, 130)}`));
  }

  {
    let tvId = '117376';
    try {
      const info = await imdb.getTitleInfo({ imdbId: 'tt13433812', type: 'series' });
      tvId = String(info.tmdbId || tvId).replace(/\D/g, '') || tvId;
      console.log(`\nCinemeta: tt13433812 → TMDB ${tvId} (${info.name})`);
    } catch (e) {
      console.log(`\nCinemeta falló (${e.message}); uso TMDB ${tvId}`);
    }
    const t0 = Date.now();
    // eslint-disable-next-line no-await-in-loop
    const streams = await cinehax.getStreams({ tmdbId: tvId, season: 1, episode: 3, probe: true });
    total += streams.length;
    console.log(`\nVincenzo T1E3 (TMDB ${tvId}) → ${streams.length} HLS en ${Date.now() - t0} ms`);
    console.log(JSON.stringify(streams.diag || {}, null, 2));
    streams.slice(0, 4).forEach((s) => console.log(`  ${s.quality || '?'} · ${s.server || '?'} · ${String(s.url).slice(0, 130)}`));
  }

  // Cobertura de series: el catálogo es irregular, se sondean varias fichas.
  for (const [name, id] of [['Lupin', '96677'], ['Breaking Bad', '1396'], ['IT: Derry', '200875']]) {
    const t0 = Date.now();
    // eslint-disable-next-line no-await-in-loop
    const streams = await cinehax.getStreams({ tmdbId: id, season: 1, episode: 1 });
    total += streams.length;
    console.log(`${name} T1E1 (TMDB ${id}) → ${streams.length} HLS en ${Date.now() - t0} ms · ${(streams.diag || {}).servers || 0} servidores`);
    streams.slice(0, 2).forEach((s) => console.log(`  ${s.quality || '?'} · ${s.server || '?'} · ${String(s.url).slice(0, 110)}`));
  }

  console.log(`\nTotal: ${total} streams`);
  process.exit(total ? 0 : 1);
})().catch((e) => {
  console.error('Fallo la sonda:', e.message);
  process.exit(2);
});
