/* Tercer diagnóstico: variante de VOE (shanelocaldog) y PelisForte por lector. */
'use strict';

const { getPage } = require('../stremio-kdramahls/lib/http');
const { resolveEmbed, unpackAll, tryUnpack, collectM3u8 } = require('../stremio-kdramahls/lib/resolvers');
const pelis = require('../stremio-kdramahls/lib/pelis');

const brief = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

(async () => {
  console.log('== voe variante ==');
  const V = 'https://shanelocaldog.com/e/svuuza1e9vsm';
  const p = await getPage(V, { referer: 'https://voe.sx/e/svuuza1e9vsm', timeoutMs: 20000 }).catch((e) => ({ err: e.message }));
  if (p.err) {
    console.log('  ERROR', p.err);
  } else {
    const b = p.body || '';
    console.log(`  ${p.status} len=${b.length} m3u8=${(b.match(/m3u8/g) || []).length} atob=${(b.match(/atob\(/g) || []).length} eval=${(b.match(/eval\(/g) || []).length}`);
    console.log('  collectM3u8:', collectM3u8(b, p.url).slice(0, 2));
    console.log('  unpack:', unpackAll(b).map((t) => `${t.length}:${brief(t, 80)}`).slice(0, 3));
    const idx = b.search(/m3u8|hls|sources/i);
    console.log('  ctx:', brief(b.slice(Math.max(0, idx - 200), idx + 400), 600));
    const big = b.match(/[A-Za-z0-9+/=]{2000,}/);
    console.log('  blob grande:', big ? `${big[0].length} chars` : 'no');
    const r = await resolveEmbed(V, { referer: 'https://voe.sx/e/svuuza1e9vsm' }).catch((e) => ({ err: e.message }));
    console.log('  resolveEmbed:', JSON.stringify(r).slice(0, 260));
  }

  console.log('\n== pelisforte vía lector ==');
  const pf = pelis.siteOf('pf');
  const hits = await pelis.searchShows(pf, 'animales').catch((e) => `ERR ${e.message}`);
  console.log('  search ->', Array.isArray(hits) ? `${hits.length} ${JSON.stringify(hits.slice(0, 3).map((h) => [h.title, h.ref]))}` : hits);
  if (Array.isArray(hits) && hits.length) {
    const s = await pelis.getStreams(pf, hits[0].ref, { movie: true, season: 1, episode: 0 }, {}).catch((e) => `ERR ${e.message}`);
    console.log('  streams ->', Array.isArray(s) ? `${s.length} ${brief(JSON.stringify(s.diag), 700)}` : s);
    if (Array.isArray(s)) for (const r of s.slice(0, 3)) console.log(`   · ${r.quality} ${r.server} ${brief(r.url, 140)}`);
  }
  console.log('\nDONE');
})();
