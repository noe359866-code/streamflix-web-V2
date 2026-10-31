/* Segundo diagnóstico: 403 de PelisForte, VOE y series de LaMovie. */
'use strict';

const { getPage, getPageFallback } = require('../stremio-kdramahls/lib/http');
const { resolveEmbed } = require('../stremio-kdramahls/lib/resolvers');
const pelis = require('../stremio-kdramahls/lib/pelis');

const brief = (s, n = 320) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

async function tryGet(label, fn) {
  try {
    const p = await fn();
    console.log(`  ${label} -> ${p.status} len=${(p.body || '').length} url=${brief(p.url, 90)}`);
    if (p.body) console.log(`     ${brief(p.body, 200)}`);
    return p;
  } catch (e) {
    console.log(`  ${label} -> ERROR ${e.status || ''} ${e.message}`);
    return null;
  }
}

(async () => {
  console.log('== pelisforte ==');
  const PF = 'https://www2.pelisforte.se/?s=animales';
  await tryGet('fetch desnudo', async () => {
    const r = await fetch(PF, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' } });
    return { status: r.status, url: r.url, body: await r.text() };
  });
  await tryGet('getPage sin referer', () => getPage(PF, { timeoutMs: 15000 }));
  await tryGet('getPage Accept */*', () => getPage(PF, { referer: '', timeoutMs: 15000, headers: { Accept: '*/*' } }));
  await tryGet('reader (jina)', () => getPageFallback(PF, { referer: 'https://www2.pelisforte.se/', timeoutMs: 20000 }));
  await tryGet('getPage ignoreBlock', () => getPage(PF, { timeoutMs: 15000, ignoreBlock: true }));

  console.log('\n== voe ==');
  const VOE = 'https://voe.sx/e/svuuza1e9vsm';
  const vp = await tryGet('embed', () => getPage(VOE, { referer: 'https://api.cinehdplus.org/', timeoutMs: 15000 }));
  if (vp && vp.body) {
    const m = /window\.location\.href\s*=\s*['"]([^'"]+)['"]/i.exec(vp.body);
    console.log('  redirect js:', m ? m[1] : 'no');
    if (m) await tryGet('salto', () => getPage(m[1], { referer: VOE, timeoutMs: 15000 }));
  }
  const r = await resolveEmbed(VOE, { referer: 'https://api.cinehdplus.org/' }).catch((e) => ({ err: e.message }));
  console.log('  resolveEmbed:', JSON.stringify(r).slice(0, 300));

  console.log('\n== lamovie series ==');
  for (const q of ['/?q=breaking', '/?q=from', '/?q=shogun']) {
    const url = `https://lamovie.org/wp-api/v1/search${q}&type=series`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
      const t = await res.text();
      const posts = (JSON.parse(t).data || {}).posts || [];
      console.log(`  ${q} -> ${res.status} posts=${posts.length} ${brief(posts.slice(0, 3).map((p) => `${p.title} [${p.type}]`).join(' | '), 200)}`);
    } catch (e) {
      console.log(`  ${q} -> ERR ${e.message}`);
    }
  }
  for (const q of ['Breaking Bad', 'From', 'Shogun']) {
    const hits = await pelis.searchShows(pelis.siteOf('lm'), q).catch((e) => []);
    console.log(`  pelis "${q}" -> ${hits.length} ${JSON.stringify(hits.slice(0, 3).map((h) => [h.title, h.kind]))}`);
  }

  console.log('\n== ch ficha/ref ==');
  const ch = pelis.siteOf('ch');
  const hits = await pelis.searchShows(ch, 'animales').catch(() => []);
  if (hits.length) {
    const s = await pelis.getStreams(ch, hits[0].ref, { movie: true, season: 1, episode: 0 }, {});
    console.log(`  streams=${s.length} diag=${brief(JSON.stringify(s.diag), 900)}`);
  }

  console.log('\nDONE');
})();
