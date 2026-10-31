/* Verificación final del pipeline completo (IMDb -> HLS) con las fuentes activas. */
'use strict';

const pipeline = require('../stremio-kdramahls/lib/pipeline');

const CASES = [
  { id: 'tt569094', type: 'movie', note: 'Spider-Man: A través del Spider-Verso' },
  { id: 'tt9140560', type: 'series:id', note: 'WandaVision T1E1' },
];

const brief = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

(async () => {
  console.log('fuentes activas:', pipeline.ALL_SOURCES.map((s) => s.key).join(','));
  for (const c of CASES) {
    const id = c.type === 'series:id' ? 'tt9140560:1:1' : c.id;
    const type = c.type === 'series:id' ? 'series' : 'movie';
    const t0 = Date.now();
    const r = await pipeline.resolveStreams({ id, type, budgetMs: 60000, fresh: true }).catch((e) => ({ error: e.message }));
    console.log(`\n### ${type} ${id} (${c.note}) en ${Date.now() - t0}ms`);
    if (r.error) {
      console.log('  ERROR', r.error);
      continue;
    }
    console.log(`  ok=${r.ok} streams=${(r.streams || []).length} motivo=${r.reason || ''}`);
    for (const s of (r.streams || []).slice(0, 3)) {
      console.log(`   · [${s.source}] ${s.quality} ${brief(s.url, 130)}`);
    }
    for (const d of (r.diag || []).filter((x) => /^pv-/.test(x.source || ''))) {
      console.log(`   diag ${d.source}: hls=${(d.streams || []).length} ${brief(JSON.stringify(d.diag), 320)}`);
    }
  }
  console.log('\nDONE');
})();
