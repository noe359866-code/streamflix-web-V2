#!/usr/bin/env node
/**
 * Sonda en vivo de las fuentes añadidas en v3.8.0:
 *
 *   Mundo Donghua   https://www.mundodonghua.com
 *   PelisPedia      https://pelispedia.is
 *   AnimeD23        https://animed23.com  (+ animed23.online)
 *
 *   node scripts/probe-nuevas-fuentes.js            # las tres
 *   node scripts/probe-nuevas-fuentes.js mdh ppd    # solo esas
 *   npm run probe:nuevas
 *
 * Hace exactamente lo que hace el addon: una búsqueda por título, abre la
 * ficha, localiza el episodio y resuelve los embeds. Es informativo (no
 * falla el proceso), no recorre catálogos ni crea cuentas.
 *
 * Sirve para comprobar desde una máquina con red (el hosting de producción o
 * tu PC) que el HTML del sitio no ha cambiado: si una fuente devuelve 0
 * enlaces, el diagnóstico dice en qué paso se quedó.
 */
'use strict';

// Mismo proxy saliente que el addon (si HYDRA_PROXY_URL está configurado).
require('../lib/proxy').installProxy();

const sources = {
  mdh: {
    mod: require('../lib/mundodonghua'),
    label: 'Mundo Donghua',
    cases: [
      { queries: ['renegade immortal', 'doupo cangqiong'], season: 1, episode: 1 },
    ],
  },
  ppd: {
    mod: require('../lib/pelispedia'),
    label: 'PelisPedia',
    cases: [
      { queries: ['matrix'], movie: true },
      { queries: ['ben 10 supremacia alienigena'], season: 1, episode: 1 },
    ],
  },
  ad23: {
    mod: require('../lib/animed23'),
    label: 'AnimeD23',
    cases: [
      { queries: ['black clover'], season: 1, episode: 1 },
      { queries: ['kimetsu no yaiba movie'], movie: true },
    ],
  },
};

const pick = process.argv.slice(2).filter((a) => sources[a]);
const keys = pick.length ? pick : Object.keys(sources);

function fmt(r) {
  const kind = r.kind || (r.url && /\.m3u8/i.test(r.url) ? 'hls' : 'media');
  const ext = (String(r.url || '').match(/\.(mp4|m4v|mkv|webm|mov)(?:[?#]|$)/i) || [])[1] || '';
  return `${kind}${ext ? `:${ext}` : ''} · ${r.quality || 'Auto'} · ${r.audio || '-'} · ${r.url}`;
}

(async () => {
  for (const key of keys) {
    const def = sources[key];
    console.log(`\n=== ${def.label} (${key}) · ${def.mod.base()} ===`);
    for (const c of def.cases) {
      let hit = null;
      for (const q of c.queries) {
        try {
          const hits = await def.mod.searchShows(q);
          console.log(`  busca "${q}" → ${hits.length} ficha(s): `
            + hits.slice(0, 4).map((h) => `${h.kind === 'movie' ? 'peli' : 'serie'}:${h.title}`).join(' | '));
          if (!hits.length) continue;
          hit = c.movie
            ? (hits.find((h) => h.kind === 'movie') || hits[0])
            : (hits.find((h) => h.kind !== 'movie') || hits[0]);
          break;
        } catch (e) {
          console.log(`  busca "${q}" → error: ${e.message}`);
        }
      }
      if (!hit) {
        console.log('  sin candidato; se salta el caso');
        continue;
      }
      const want = c.movie ? { movie: true } : { season: c.season, episode: c.episode };
      try {
        const list = await def.mod.getStreams(hit.ref, want, { probe: true });
        console.log(`  ficha: ${hit.title} · ${hit.ref}`);
        console.log(`  → ${list.length} enlace(s) reproducible(s)`);
        for (const r of list.slice(0, 6)) console.log(`    ${fmt(r)}`);
        if (list.diag) console.log(`  diagnóstico: ${JSON.stringify(list.diag).slice(0, 600)}`);
      } catch (e) {
        console.log(`  getStreams → error: ${e.message}`);
      }
    }
  }
  console.log('\nNota: 0 enlaces no es un fallo del addon: puede ser el sitio caído,');
  console.log('un reto de Cloudflare desde esta IP o un cambio de HTML. El diagnóstico');
  console.log('de cada caso indica el paso (búsqueda, ficha, reproductor, resolución).');
})();
