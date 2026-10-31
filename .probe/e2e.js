'use strict';

/** E2E: fuentes de anime por dentro y a través del pipeline (ids reales de IMDb). */

const fs = require('fs');
const pipeline = require('../stremio-kdramahls/lib/pipeline');
const anime = require('../stremio-kdramahls/lib/anime');

const out = { direct: [], pipeline: [] };

async function direct(siteKey, query, prefer, season, episode) {
  const site = anime.siteOf(siteKey);
  const src = anime.createSource(site);
  const row = { site: siteKey, query };
  try {
    const hits = await src.searchShows(query);
    row.hits = hits.slice(0, 6).map((h) => `${h.title}|${h.slug}`);
    const pick = hits.find((h) => prefer && prefer.test(h.title)) || hits[0];
    if (!pick) throw new Error('sin coincidencias');
    row.picked = pick.title;
    const meta = await src.getMeta(pick.slug, pick.kind);
    row.meta = { name: meta.name, episodes: meta.videos.length };
    const list = await src.getStreams(pick.slug, season, episode, {});
    row.streams = list.map((s) => ({ url: s.url.slice(0, 100), quality: s.quality, server: s.server, audio: s.audio }));
    row.diag = list.diag && {
      page: list.diag.page, embeds: list.diag.embeds, hls: list.diag.hls, reason: list.diag.reason,
      resolved: (list.diag.resolve && list.diag.resolve.embeds || []).map((e) => `${e.host}:${e.ok ? 'ok' : e.reason}`),
    };
  } catch (e) {
    row.error = e.message.slice(0, 140);
  }
  out.direct.push(row);
}

async function viaPipeline(id) {
  const r = await pipeline.resolveStreams({
    id,
    type: 'series',
    budgetMs: 60000,
    fresh: true,
    sources: pipeline.ALL_SOURCES.filter((s) => ['an-lat', 'an-ia', 'an-aj'].includes(s.key)),
  }).catch((e) => ({ ok: false, reason: 'EXC ' + e.message }));
  out.pipeline.push({
    id,
    ok: r.ok,
    reason: r.reason,
    names: r.info && r.info.names,
    streams: (r.streams || []).map((s) => ({ url: s.url.slice(0, 90), quality: s.quality, source: s.source, server: s.server, match: s.matchTitle, se: `${s.season}x${s.episode}`, audio: s.audio })),
    search: (r.search || []).map((x) => `${x.source}=${x.found}${x.error ? `!${x.error.slice(0, 40)}` : ''}`),
    picks: (r.sources || []).map((s) => `${s.source}:${s.count}${s.error ? `!${s.error.slice(0, 30)}` : ''}`),
  });
}

(async () => {
  await direct('lat', 'black clover', /latino/i, 1, 1);
  await direct('lat', 'naruto', /latino/i, 1, 1);
  await direct('ia', 'jujutsu kaisen', null, 1, 1);
  await direct('ia', 'black clover', null, 1, 1);

  await viaPipeline('tt0409591:1:1');  // Naruto
  await viaPipeline('tt12343534:1:1'); // Jujutsu Kaisen
  await viaPipeline('tt2560140:1:1');  // Attack on Titan

  fs.writeFileSync(process.argv[2] || '/tmp/e2e.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/e2e.json', JSON.stringify({ ...out, fatal: e.message }, null, 1));
});
