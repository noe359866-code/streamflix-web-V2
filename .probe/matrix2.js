/* Matriz 2: cada fuente por separado (sin competir por el presupuesto). */
'use strict';

process.env.ADDON_EXPERIMENTAL = '1';

const pipeline = require('../stremio-kdramahls/lib/pipeline');

const clip = (s, n = 150) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CASE = {
  movie: { id: 'tt0137523', type: 'movie', note: 'Fight Club' },
  series: { id: 'tt11198330:3:1', type: 'series', note: 'La casa del dragón T3E1' },
  dorama: { id: 'tt10850932:1:1', type: 'series', note: 'Crash Landing on You T1E1' },
  anime: { id: 'tt0388629:1:1', type: 'series', note: 'One Piece T1E1' },
  cartoon: { id: 'tt0214341:1:1', type: 'series', note: 'Dragon Ball Z T1E1' },
};

function casesFor(key) {
  if (/^an-/.test(key)) return [CASE.anime, CASE.anime2 || CASE.series];
  if (/^ct-/.test(key)) return [CASE.cartoon, CASE.anime];
  if (/^pv-/.test(key) || key === 'dtp') return [CASE.movie, CASE.series];
  return [CASE.dorama, CASE.series];
}

(async () => {
  const sources = pipeline.ALL_SOURCES;
  console.log(`verificación individual · ${sources.length} fuentes · ${new Date().toISOString()}`);
  const summary = [];

  for (const src of sources) {
    console.log(`\n${'='.repeat(78)}\n## ${src.key} · ${src.label}${src.experimental ? ' (experimental)' : ''}`);
    let best = 0;
    const notes = [];
    for (const c of casesFor(src.key)) {
      const t0 = Date.now();
      let out;
      try {
        // eslint-disable-next-line no-await-in-loop
        out = await pipeline.resolveStreams({
          id: c.id, type: c.type, budgetMs: 50000, fresh: true, sources: [src],
        });
      } catch (e) {
        console.log(`  ${c.id} ERROR ${e.message}`);
        notes.push(`${c.id}: ${e.message}`);
        continue;
      }
      const n = (out.streams || []).length;
      best = Math.max(best, n);
      console.log(`  ${c.id} (${c.note}) → hls=${n} ${out.reason ? `reason=${clip(out.reason, 110)}` : ''} (${Date.now() - t0}ms)`);
      for (const s of (out.streams || []).slice(0, 3)) {
        console.log(`     · ${s.quality} ${clip(s.url, 95)}`);
      }
      const failed = (out.search || []).filter((x) => x.error);
      if (failed.length) {
        const msg = `${c.id}: ${clip(failed[0].error, 120)}`;
        console.log(`     err: ${clip(failed[0].error, 160)}`);
        notes.push(msg);
      }
      if (!n) {
        const withDiag = (out.sources || []).find((s) => s.diag && s.diag.length);
        if (withDiag) console.log(`     diag: ${clip(JSON.stringify(withDiag.diag), 260)}`);
        const picks = (out.search || []).flatMap((x) => x.picked || []).map((p) => p.title);
        if (picks.length) console.log(`     fichas: ${clip(picks.join(' | '), 200)}`);
      }
      await sleep(2500);
    }
    summary.push({ key: src.key, label: src.label, best, notes });
  }

  console.log(`\n${'='.repeat(78)}\n## RESUMEN`);
  for (const s of summary) {
    console.log(`${s.best > 0 ? '✅' : '✖'} ${s.key.padEnd(9)} ${String(s.label).padEnd(17)} hls=${s.best} ${s.notes.length ? `· ${clip(s.notes[0], 110)}` : ''}`);
  }
  const ok = summary.filter((s) => s.best > 0).length;
  console.log(`\nfuentes con HLS verificado: ${ok}/${summary.length}`);
  console.log('\nDONE');
})();
