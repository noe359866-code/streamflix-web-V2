/* Prueba real (en GitHub Actions) del módulo ya integrado en el pipeline. */
'use strict';

const pelis = require('../stremio-kdramahls/lib/pelis');

const CASES = [
  { key: 'pf', title: 'Animales fantásticos: los secretos de Dumbledore', want: { movie: true } },
  { key: 'ch', title: 'Animales', want: { movie: true } },
  { key: 'pj', title: 'Spider-Man: A través del Spider-Verso', want: { movie: true } },
  { key: 'pj', title: 'WandaVision', want: { movie: false, season: 1, episode: 1 } },
  { key: 'lm', title: 'Animales', want: { movie: true } },
  { key: 'lm', title: 'Vision Quest', want: { movie: false, season: 1, episode: 1 } },
];

function brief(v, n = 240) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return (s || '').slice(0, n);
}

(async () => {
  for (const c of CASES) {
    const site = pelis.siteOf(c.key);
    const label = `${c.key} "${c.title}"${c.want.movie ? ' [película]' : ` [T${c.want.season}E${c.want.episode}]`}`;
    try {
      const hits = await pelis.searchShows(site, c.title);
      console.log(`\n### ${label}`);
      console.log(`  búsqueda: ${hits.length} fichas → ${brief(hits.slice(0, 3).map((h) => `${h.title} (${h.year || '?'}) [${h.kind}] ${h.ref}`))}`);
      if (!hits.length) continue;
      const cands = hits.slice(0, 2);
      for (const cand of cands) {
        const t0 = Date.now();
        const list = await pelis.getStreams(site, cand.ref, c.want, {});
        const dt = Date.now() - t0;
        const diag = list && list.diag ? brief(list.diag, 600) : '';
        console.log(`  ref ${cand.ref} → ${list.length} HLS en ${dt}ms ${diag}`);
        for (const r of list.slice(0, 3)) {
          console.log(`     · ${r.quality || '?'} ${r.server || ''} ${brief(r.url, 130)}`);
        }
        if (list.length) break;
      }
    } catch (e) {
      console.log(`\n### ${label}\n  ERROR: ${e.message}`);
    }
  }
  console.log('\nDONE');
})();
