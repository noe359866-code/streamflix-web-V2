'use strict';

// Ejecutar desde el host publicado para verificar red, no solo fixtures.
// No imprime URLs firmadas, claves ni cabeceras de reproducción.
require('../lib/proxy').installProxy();
const { SELECTABLE_SOURCES } = require('../lib/pipeline');
const { redactSecrets } = require('../lib/util');
const id = process.argv[2];
if (!/^\d+$/.test(id || '')) {
  console.error('Uso: node scripts/probe-selected-players.js <tmdb> [temporada episodio]');
  process.exitCode = 2;
} else {
  const movie = process.argv[3] == null;
  const want = { movie, season: movie ? null : Number(process.argv[3]),
    episode: movie ? null : Number(process.argv[4] || 1) };
  Promise.all(SELECTABLE_SOURCES.filter(source => ['vim', 'vap', 'fpy', 'ulp'].includes(source.key)).map(async (source) => {
    const diag = [];
    const start = Date.now();
    try {
      const results = await source.resolveByTmdbId(id, want, { diag, scrapeEmbeds: true });
      const hls = results.filter(r => r.format === 'hls').length;
      const video = results.filter(r => r.kind === 'video' || r.format === 'video').length;
      const external = results.filter(r => r.kind === 'external').length;
      console.log(JSON.stringify({ source: source.label, ms: Date.now() - start, hls, video, external,
        reason: external ? 'Solo enlace externo, no HLS/MP4' : diag.find(d => d.reason || d.error)?.reason || diag.find(d => d.error)?.error || null }));
      if (source.key !== 'fpy' && !hls && !video) process.exitCode = 1;
    } catch (error) {
      console.error(JSON.stringify({ source: source.label, error: redactSecrets(error.message) }));
      process.exitCode = 1;
    }
  })).catch(error => { console.error(redactSecrets(error.message)); process.exitCode = 1; });
}
