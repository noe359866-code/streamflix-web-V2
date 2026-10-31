'use strict';

/** Prueba de extremo a extremo del pipeline con las fuentes de anime. */

const fs = require('fs');
const pipeline = require('../stremio-kdramahls/lib/pipeline');

const CASES = [
  { id: 'tt7440726:1:1', type: 'series', note: 'Black Clover T1E1' },
  { id: 'tt7440726:1:3', type: 'series', note: 'Black Clover T1E3' },
  { id: 'tt12343534:1:1', type: 'series', note: 'Jujutsu Kaisen T1E1' },
];

(async () => {
  const out = [];
  for (const c of CASES) {
    const t0 = Date.now();
    let r;
    try {
      // eslint-disable-next-line no-await-in-loop
      r = await pipeline.resolveStreams({
        id: c.id,
        type: c.type,
        budgetMs: 60000,
        fresh: true,
        sources: pipeline.ALL_SOURCES.filter((s) => ['an-lat', 'an-ia', 'an-aj'].includes(s.key)),
      });
    } catch (e) {
      r = { ok: false, error: e.message };
    }
    out.push({
      case: c.note,
      id: c.id,
      ok: r.ok,
      reason: r.reason,
      ms: Date.now() - t0,
      names: r.info && r.info.names,
      queries: r.queries,
      search: (r.search || []).map((x) => ({
        source: x.source, query: x.query, found: x.found, error: x.error, ranked: x.ranked, picked: x.picked,
      })),
      streams: (r.streams || []).map((s) => ({
        url: s.url.slice(0, 110), quality: s.quality, server: s.server, source: s.source,
        audio: s.audio, season: s.season, episode: s.episode, match: s.matchTitle,
      })),
      sources: (r.sources || []).map((s) => ({
        source: s.source, count: s.count, error: s.error,
        diag: (s.diag || []).map((d) => ({
          title: d.title, steps: Object.keys(d).filter((k) => d[k] != null),
          error: d.error, challenge: d.challenge, hls: d.hls,
          ep: d.episode, detail: d.detail && {
            embeds: d.detail.embeds, hls: d.detail.hls, reason: d.detail.reason, page: d.detail.page,
            resolved: (d.detail.resolve && d.detail.resolve.embeds || []).map((e) => ({ host: e.host, ok: e.ok, reason: e.reason })),
          },
        })),
      })),
    });
  }
  fs.writeFileSync(process.argv[2] || '/tmp/e2e.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/e2e.json', JSON.stringify({ fatal: e.message }, null, 1));
});
