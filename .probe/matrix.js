/* Matriz de verificación: todas las fuentes contra casos reales. */
'use strict';

process.env.ADDON_EXPERIMENTAL = '1';

const pipeline = require('../stremio-kdramahls/lib/pipeline');

const clip = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CASES = [
  { id: 'tt0111161', type: 'movie', note: 'Sueño de fuga' },
  { id: 'tt0137523', type: 'movie', note: 'Fight Club' },
  { id: 'tt0903747:1:1', type: 'series', note: 'Breaking Bad T1E1' },
  { id: 'tt11198330:3:1', type: 'series', note: 'La casa del dragón T3E1' },
  { id: 'tt10850932:1:1', type: 'series', note: 'Crash Landing on You T1E1' },
  { id: 'tt0388629:1:1', type: 'series', note: 'One Piece T1E1 (anime)' },
  { id: 'tt0409591:1:1', type: 'series', note: 'Naruto T1E1 (anime)' },
  { id: 'tt0214341:1:1', type: 'series', note: 'Dragon Ball Z T1E1 (animación)' },
];

const tally = new Map();
const bump = (key, label, field) => {
  const cur = tally.get(key) || { label, cases: 0, ok: 0, errors: [], hls: 0 };
  cur[field] += 1;
  tally.set(key, cur);
};

(async () => {
  console.log(`fuentes registradas: ${pipeline.ALL_SOURCES.length} · por defecto: ${pipeline.DEFAULT_SOURCES.length}`);
  console.log(pipeline.ALL_SOURCES.map((s) => `${s.key}${s.experimental ? '*' : ''}`).join(' '));

  for (const c of CASES) {
    const t0 = Date.now();
    console.log(`\n${'='.repeat(78)}\n## ${c.id} · ${c.note}`);
    let out;
    try {
      out = await pipeline.resolveStreams({
        id: c.id, type: c.type, budgetMs: 90000, fresh: true, sources: pipeline.ALL_SOURCES,
      });
    } catch (e) {
      console.log('  ERROR', e.message);
      continue;
    }
    console.log(`  ok=${out.ok} streams=${out.streams.length} reason=${clip(out.reason, 120)} (${Date.now() - t0}ms)`);
    for (const s of out.streams.slice(0, 6)) {
      console.log(`   · [${s.source}] ${s.quality} ${clip(s.url, 100)}`);
    }

    const bySource = new Map();
    for (const s of out.search || []) {
      if (!bySource.has(s.source)) bySource.set(s.source, { found: 0, picked: 0, error: '', hls: 0, diag: '' });
      const row = bySource.get(s.source);
      if (s.found) row.found = s.found;
      if (s.picked && s.picked.length) row.picked = s.picked.length;
      if (s.error) row.error = s.error;
    }
    for (const s of out.sources || []) {
      const row = bySource.get(s.source) || { found: 0, picked: 0, error: '', hls: 0, diag: '' };
      row.hls = Math.max(row.hls, s.count || 0);
      if (s.error) row.error = s.error;
      if (s.diag && s.diag.length) row.diag = clip(JSON.stringify(s.diag), 220);
      bySource.set(s.source, row);
    }
    for (const [key, row] of bySource) {
      const label = (pipeline.ALL_SOURCES.find((s) => s.key === key) || {}).label || key;
      bump(key, label, 'cases');
      if (row.hls > 0) {
        bump(key, label, 'ok');
        bump(key, label, 'hls');
      }
      if (row.error) {
        const t = tally.get(key);
        if (t.errors.length < 3) t.errors.push(clip(row.error, 90));
      }
      const flag = row.hls > 0 ? '✅' : (row.error ? '✖' : '·');
      console.log(`   ${flag} ${key.padEnd(9)} found=${row.found} picked=${row.picked} hls=${row.hls} ${row.error ? `err=${clip(row.error, 90)}` : ''}`);
      if (!row.hls && row.diag) console.log(`       diag: ${row.diag}`);
    }
    await sleep(3000);
  }

  console.log(`\n${'='.repeat(78)}\n## Resumen por fuente`);
  const rows = [...tally.entries()].sort((a, b) => b[1].ok - a[1].ok || a[0].localeCompare(b[0]));
  for (const [key, r] of rows) {
    console.log(`${r.ok > 0 ? '✅' : (r.cases ? '✖' : '·')} ${key.padEnd(9)} ${String(r.label).padEnd(16)} ${r.ok}/${r.cases} casos con HLS ${r.errors.length ? `· ${r.errors[0]}` : ''}`);
  }
  console.log('\nDONE');
})();
