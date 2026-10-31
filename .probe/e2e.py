'use strict';

/** E2E en vivo de LACartoons y Danimados (search -> ficha -> episodio -> HLS). */

const fs = require('fs');
const pipeline = require('../stremio-kdramahls/lib/pipeline');
const ct = require('../stremio-kdramahls/lib/cartoons');

const out = { direct: [], pipeline: [] };

async function direct(siteKey, query, prefer, season, episode) {
  const site = ct.siteOf(siteKey);
  const src = ct.createSource(site);
  const row = { site: siteKey, query };
  try {
    const hits = await src.searchShows(query);
    row.hits = hits.slice(0, 6).map((h) => `${h.title}|${h.slug}`);
    const pick = hits.find((h) => prefer && prefer.test(h.title)) || hits[0];
    if (!pick) throw new Error('sin coincidencias');
    row.picked = pick.title;
    const meta = await src.getMeta(pick.slug);
    row.meta = { name: meta.name, episodes: meta.videos.length, first: meta.videos.slice(0, 2).map((v) => `${v.season}x${v.episode}`) };
    const list = await src.getStreams(pick.slug, season, episode, {});
    row.streams = list.map((s) => ({ url: s.url.slice(0, 110), quality: s.quality, server: s.server, audio: s.audio, subs: (s.subtitles || []).length }));
    row.diag = list.diag && {
      page: list.diag.page, embeds: list.diag.embeds, options: list.diag.options, hls: list.diag.hls, reason: list.diag.reason,
      cube: list.diag.cube,
      resolved: ((list.diag.resolve && list.diag.resolve.embeds) || []).map((e) => `${e.host}:${e.ok ? 'ok' : e.reason}`),
    };
  } catch (e) {
    row.error = e.message.slice(0, 160);
  }
  out.direct.push(row);
}

async function via(id) {
  const r = await pipeline.resolveStreams({
    id,
    type: 'series',
    budgetMs: 60000,
    fresh: true,
    sources: pipeline.ALL_SOURCES.filter((s) => ['ct-lc', 'ct-dm'].includes(s.key)),
  }).catch((e) => ({ ok: false, reason: 'EXC ' + e.message }));
  out.pipeline.push({
    id,
    ok: r.ok,
    reason: r.reason,
    names: r.info && r.info.names,
    search: (r.search || []).map((x) => `${x.source}=${x.found}${x.error ? `!${x.error.slice(0, 40)}` : ''}`),
    streams: (r.streams || []).map((s) => ({ url: s.url.slice(0, 90), quality: s.quality, source: s.source, server: s.server, match: s.matchTitle, se: `${s.season}x${s.episode}` })),
    sources: (r.sources || []).map((s) => `${s.source}:${s.count}${s.error ? `!${s.error.slice(0, 30)}` : ''}`),
  });
}

(async () => {
  await direct('lc', 'dragon ball z', /dragon ball z/i, 1, 1);
  await direct('lc', 'dragon ball z', /dragon ball z/i, 1, 5);
  await direct('lc', 'coraje', null, 1, 1);
  await direct('lc', 'coraje', null, 1, 3);
  await direct('dm', 'iron man', /anime/i, 1, 1);
  await direct('dm', 'scooby', null, 1, 1);

  await via('tt0214341:1:1'); // Dragon Ball Z
  await via('tt0214341:1:2'); // Dragon Ball Z, otro episodio
  await via('tt0063950:1:1'); // Scooby-Doo, Where Are You!

  fs.writeFileSync(process.argv[2] || '/tmp/e2e.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/e2e.json', JSON.stringify({ ...out, fatal: e.message }, null, 1));
});
