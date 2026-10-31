/* Verificación real de las tres fuentes nuevas a través del pipeline. */
'use strict';

const pipeline = require('../stremio-kdramahls/lib/pipeline');

const clip = (s, n = 110) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

const CASES = [
  { key: 'an-yt', q: 'one piece', want: { movie: false, season: 1, episode: 1159 } },
  { key: 'an-yt', q: 'one piece', want: { movie: false, season: 1, episode: 1 } },
  { key: 'dr-prs', q: 'the double', want: { movie: false, season: 1, episode: 1 } },
  { key: 'dr-prs', q: 'goblin', want: { movie: false, season: 1, episode: 1 } },
  { key: 'dr-lat', q: 'goblin', want: { movie: false, season: 1, episode: 1 } },
  { key: 'dr-lat', q: 'mision secreta', want: { movie: true } },
];

(async () => {
  for (const c of CASES) {
    const src = pipeline.ALL_SOURCES.find((s) => s.key === c.key);
    if (!src) {
      console.log(`\n## ${c.key} NO REGISTRADA`);
      continue;
    }
    const t0 = Date.now();
    console.log(`\n${'='.repeat(72)}\n## ${c.key} "${c.q}" ${JSON.stringify(c.want)}`);
    try {
      const cands = await src.search(c.q);
      console.log(`  candidatos: ${cands.length} · ${cands.slice(0, 4).map((x) => `${x.title}[${x.kind}]`).join(' | ')}`);
      if (!cands.length) continue;
      const diag = [];
      const list = await src.resolve(cands, c.want, { diag });
      console.log(`  streams: ${list.length} (${Date.now() - t0}ms)`);
      for (const s of list.slice(0, 4)) console.log(`   · ${s.quality} ${s.source} ${clip(s.url)}`);
      console.log('  diag:', clip(JSON.stringify(diag), 900));
    } catch (e) {
      console.log('  ERROR', e.message);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  console.log('\nDONE');
})();
