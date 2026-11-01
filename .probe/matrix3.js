/* Matriz 3: por qué algunas fuentes no eligen ficha. */
'use strict';

process.env.ADDON_EXPERIMENTAL = '1';

const pipeline = require('../stremio-kdramahls/lib/pipeline');
const imdb = require('../stremio-kdramahls/lib/imdb');
const { rankMatches } = require('../stremio-kdramahls/lib/match');

const clip = (s, n = 140) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

const IDS = ['tt10850932:1:1', 'tt11198330:3:1', 'tt0388629:1:1'];
const KEYS = ['dr-prs', 'dr-lat', 'pv-vpu', 'pv-cv3', 'an-lat', 'an-ia'];

(async () => {
  for (const id of IDS) {
    const [imdbId, season, episode] = id.split(':');
    const want = { movie: !season, season: Number(season) || 1, episode: Number(episode) || 1 };
    console.log(`\n${'='.repeat(78)}\n## ${id}`);
    let info;
    try {
      info = await imdb.getTitleInfo(imdbId);
    } catch (e) {
      console.log('  IMDB ERROR', e.message);
      continue;
    }
    const queries = imdb.queriesFromInfo(info);
    console.log(`  names: ${clip((info.names || []).join(' | '), 200)}`);
    console.log(`  aliases: ${clip((info.aliases || []).join(' | '), 160)}`);
    console.log(`  type=${info.type} videos=${(info.videos || []).length} source=${info.source}`);
    console.log(`  queries: ${queries.join(' | ')}`);

    for (const key of KEYS) {
      const src = pipeline.ALL_SOURCES.find((s) => s.key === key);
      if (!src) continue;
      // eslint-disable-next-line no-await-in-loop
      const q = queries[0];
      let hits = [];
      try {
        hits = await src.search(q);
      } catch (e) {
        console.log(`  ${key}: search error ${clip(e.message, 100)}`);
        continue;
      }
      const ranked = rankMatches(info.names.length ? info.names : [info.name], hits, {
        year: info.year, season: want.movie ? null : want.season,
      }).sort((a, b) => b.score - a.score);
      const top = ranked.slice(0, 4).map((r) => `${clip(r.title, 34)}=${Number(r.score).toFixed(2)}`);
      console.log(`  ${key}: q="${clip(q, 40)}" hits=${hits.length} ranked=${ranked.length} ${top.join(' | ')}`);
    }
  }
  console.log('\nDONE');
})();
