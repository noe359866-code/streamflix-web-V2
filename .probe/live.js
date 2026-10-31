/* Verificación real de vpu y cv3 + última comprobación de compucalitv. */
'use strict';

const pipeline = require('../stremio-kdramahls/lib/pipeline');
const pelis = require('../stremio-kdramahls/lib/pelis');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const brief = (s, n = 260) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const PV = pipeline.ALL_SOURCES.filter((s) => s.key.startsWith('pv-'));

async function get(url, ref) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: ref || url } });
  return { status: r.status, body: await r.text() };
}

(async () => {
  console.log('fuentes pv:', PV.map((s) => `${s.key}/${s.label}`).join(', '));

  const cases = [
    { id: 'tt8905884', type: 'movie', note: 'Venom: El último baile (2024)' },
    { id: 'tt11198330:3:1', type: 'series', note: 'La casa del dragón T3E1' },
  ];
  for (const c of cases) {
    const t0 = Date.now();
    const r = await pipeline
      .resolveStreams({ id: c.id, type: c.type, budgetMs: 70000, fresh: true, sources: PV })
      .catch((e) => ({ error: e.message }));
    console.log(`\n### ${c.type} ${c.id} — ${c.note} (${Date.now() - t0}ms)`);
    if (r.error) {
      console.log('  ERROR', r.error);
      continue;
    }
    console.log(`  ok=${r.ok} streams=${(r.streams || []).length} ${r.reason || ''}`);
    for (const s of (r.streams || []).slice(0, 5)) {
      console.log(`   · [${s.source}] ${s.quality} ${brief(s.url, 120)}`);
    }
  }

  // Módulo directo: por si el título no coincide en IMDb
  console.log('\n### módulo directo');
  for (const [key, q, want] of [
    ['vpu', 'Venom el ultimo baile', { movie: true }],
    ['cv3', 'Venom el ultimo baile', { movie: true }],
    ['cv3', 'La casa del dragon', { movie: false, season: 3, episode: 1 }],
  ]) {
    const site = pelis.siteOf(key);
    try {
      const hits = await pelis.searchShows(site, q);
      console.log(`  ${key} "${q}" -> ${hits.length} fichas: ${brief(JSON.stringify(hits.slice(0, 2).map((h) => [h.title, h.ref])))}`);
      if (!hits.length) continue;
      const list = await pelis.getStreams(site, hits[0].ref, want, {});
      console.log(`    streams=${list.length} diag=${brief(JSON.stringify(list.diag), 500)}`);
      for (const s of list.slice(0, 3)) console.log(`     · ${s.quality} ${brief(s.url, 110)}`);
    } catch (e) {
      console.log(`    ERROR ${e.message}`);
    }
  }

  // compucalitv: ¿el script inline tiene algún reproductor?
  console.log('\n### compucalitv: script del player');
  const ficha = 'https://compucalitv.lol/peliculas/street-fighter-2026-hdts-1080p-latino-digital/';
  const p = await get(ficha, 'https://compucalitv.lol/');
  const m = /src="data:text\/javascript;base64,([A-Za-z0-9+/=]+)"/.exec(p.body);
  console.log('  inline base64:', m ? `${m[1].length} chars` : 'no');
  if (m) {
    const js = Buffer.from(m[1], 'base64').toString('utf8');
    console.log('  JS:', brief(js, 1200));
    for (const pat of ['psOpenPlayer', 'iframe', 'm3u8', 'file', 'src', 'playerUrl']) {
      const n = (js.match(new RegExp(pat, 'gi')) || []).length;
      if (n) {
        const i = js.search(new RegExp(pat, 'i'));
        console.log(`  ${pat}×${n}:`, brief(js.slice(Math.max(0, i - 80), i + 160), 240));
      }
    }
  }

  console.log('\nDONE');
})();
