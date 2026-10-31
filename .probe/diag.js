/* Diagnóstico de las fuentes que fallaron en la prueba real. */
'use strict';

const { getPage } = require('../stremio-kdramahls/lib/http');
const pelis = require('../stremio-kdramahls/lib/pelis');

const URLS = [
  'https://www2.pelisforte.se/',
  'https://www2.pelisforte.se/?s=animales',
  'https://www2.pelisforte.se/?s=Animales%20fant%C3%A1sticos%3A%20los%20secretos%20de%20Dumbledore',
  'https://cinehdplus.org/?s=animales',
  'https://lamovie.org/wp-api/v1/search?q=Breaking%20Bad',
];

function brief(s, n = 300) {
  return String(s || '').replace(/\s+/g, ' ').slice(0, n);
}

(async () => {
  for (const url of URLS) {
    try {
      const p = await getPage(url, { referer: 'https://www.google.com/', timeoutMs: 15000 });
      const body = p.body || '';
      console.log(`\n### ${url}\n  ${p.status} len=${body.length} fichas=${(body.match(/\/pelicula[-\/]/g) || []).length}`);
      console.log(`  ${brief(body, 400)}`);
    } catch (e) {
      console.log(`\n### ${url}\n  ERROR ${e.status || ''}: ${e.message}`);
    }
  }

  // LaMovie: series en su buscador
  const lm = pelis.siteOf('lm');
  for (const q of ['Breaking Bad', 'The Last of Us', 'Vision Quest']) {
    const hits = await pelis.searchShows(lm, q).catch((e) => `ERR ${e.message}`);
    console.log(`\nlm "${q}" -> ${Array.isArray(hits) ? JSON.stringify(hits.slice(0, 3).map((h) => [h.title, h.kind, h.ref])) : hits}`);
  }

  // CineHDPlus: ficha + cadena
  const ch = pelis.siteOf('ch');
  const hits = await pelis.searchShows(ch, 'animales').catch((e) => `ERR ${e.message}`);
  console.log(`\nch search -> ${Array.isArray(hits) ? JSON.stringify(hits.slice(0, 3).map((h) => [h.title, h.kind, h.ref])) : hits}`);
  if (Array.isArray(hits) && hits.length) {
    const list = await pelis.getStreams(ch, hits[0].ref, { movie: true, season: 1, episode: 0 }, {});
    console.log(`ch streams -> ${list.length} ${brief(JSON.stringify(list.diag))}`);
    for (const r of list.slice(0, 3)) console.log(`   · ${r.quality} ${r.server} ${brief(r.url, 150)}`);
  }

  // PelisForte: ficha + cadena (si el buscador respondió)
  const pf = pelis.siteOf('pf');
  const pfHits = await pelis.searchShows(pf, 'animales').catch((e) => `ERR ${e.message}`);
  console.log(`\npf search -> ${Array.isArray(pfHits) ? JSON.stringify(pfHits.slice(0, 3).map((h) => [h.title, h.kind, h.ref])) : pfHits}`);
  if (Array.isArray(pfHits) && pfHits.length) {
    const list = await pelis.getStreams(pf, pfHits[0].ref, { movie: true, season: 1, episode: 0 }, {});
    console.log(`pf streams -> ${list.length} ${brief(JSON.stringify(list.diag), 600)}`);
    for (const r of list.slice(0, 3)) console.log(`   · ${r.quality} ${r.server} ${brief(r.url, 150)}`);
  }

  console.log('\nDONE');
})();
