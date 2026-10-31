'use strict';

/**
 * Sondeo en vivo de las fuentes de anime (se ejecuta en GitHub Actions,
 * donde sí hay salida a internet). Escribe un JSON con el resultado de
 * searchShows / getMeta / getStreams de cada sitio.
 */

const fs = require('fs');
const anime = require('../stremio-kdramahls/lib/anime');

const out = { when: new Date().toISOString(), node: process.version, sites: {} };

async function probeSite(site, slugHint, season, episode) {
  const r = { key: site.key, label: site.label, base: site.base() };
  const src = anime.createSource(site);
  try {
    const t0 = Date.now();
    const hits = await src.searchShows(slugHint);
    r.search = {
      ms: Date.now() - t0,
      count: hits.length,
      top: hits.slice(0, 5).map((h) => ({ slug: h.slug, title: h.title, kind: h.kind, year: h.year, lang: h.lang })),
    };
    const slug = (hits[0] && hits[0].slug) || slugHint.split(' ')[0];
    r.slug = slug;
    const t1 = Date.now();
    const meta = await src.getMeta(slug, (hits[0] && hits[0].kind) || 'series');
    r.meta = {
      ms: Date.now() - t1,
      name: meta.name,
      kind: meta.kind,
      episodes: (meta.videos || []).length,
      first: (meta.videos || []).slice(0, 2),
      poster: !!meta.poster,
      description: (meta.description || '').slice(0, 80),
    };
    const t2 = Date.now();
    const list = await src.getStreams(slug, season, episode, { probe: false });
    r.streams = {
      ms: Date.now() - t2,
      count: list.length,
      items: list.slice(0, 5).map((s) => ({ url: s.url.slice(0, 120), quality: s.quality, server: s.server, audio: s.audio })),
      diag: list.diag ? JSON.parse(JSON.stringify(list.diag)).slice ? undefined : list.diag : null,
      diagSummary: list.diag ? {
        page: list.diag.page,
        embeds: list.diag.embeds,
        expanded: list.diag.expanded,
        hls: list.diag.hls,
        reason: list.diag.reason,
        resolved: (list.diag.resolve && list.diag.resolve.embeds || []).map((e) => ({ host: e.host, ok: e.ok, reason: e.reason, server: e.server })),
      } : null,
    };
  } catch (e) {
    r.error = e.message;
    r.challenge = !!e.challenge;
    r.status = e.status;
  }
  return r;
}

(async () => {
  out.sites.lat = await probeSite(anime.siteOf('lat'), 'black clover', 1, 1);
  out.sites.ia = await probeSite(anime.siteOf('ia'), 'black clover', 1, 1);
  out.sites.aj = await probeSite(anime.siteOf('aj'), 'naruto', 1, 1);

  // Películas de AnimeJara (ruta /movie/<slug>/)
  try {
    const aj = anime.createSource(anime.siteOf('aj'));
    const list = await aj.getMovieStreams('boruto-naruto-the-movie', { probe: false });
    out.movieAj = { count: list.length, items: list.map((s) => s.url.slice(0, 120)), diag: list.diag && list.diag.reason };
  } catch (e) {
    out.movieAj = { error: e.message, challenge: !!e.challenge };
  }

  fs.writeFileSync(process.argv[2] || '/tmp/anime-live.json', JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out.sites.lat.search || {}, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/anime-live.json', JSON.stringify({ fatal: e.message }, null, 1));
  process.exit(0);
});
