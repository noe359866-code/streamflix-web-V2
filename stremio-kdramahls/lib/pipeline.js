'use strict';

/**
 * Pipeline "solo streams":
 *
 *   ID de IMDb -> título(s) -> búsqueda en DoramasYT / DoramasFlix /
 *   AsiaLiveAction -> ficha -> episodio equivalente -> embeds -> .m3u8
 *
 * Nada de catálogo. Si el título no está en ninguna web, devuelve [].
 */

const dyt = require('./doramasyt');
const dfx = require('./doramasflix');
const ala = require('./asialiveaction');
const imdb = require('./imdb');
const { rankMatches, selectMatches, mapEpisode } = require('./match');
const { Cache } = require('./cache');
const { withTimeout, isHlsUrl, qualityRank, dedupeBy, log } = require('./util');

const resultCache = new Cache(10 * 60 * 1000, 300); // 10 min por episodio

const SEARCH_TIMEOUT = 15000;
const INFO_TIMEOUT = 15000;
const DIRECT_TIMEOUT = 25000;
const MAX_QUERIES = 3;
const MAX_PER_SOURCE = 2;

/** Añade datos del match a cada stream para poder mostrarlos/etiquetarlos. */
function decorate(list, cand, ep, label) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && isHlsUrl(r.url))
    .map((r) => ({
      ...r,
      source: r.source || label,
      matchTitle: cand.title,
      matchedSeason: ep.season,
      matchedEpisode: ep.episode,
      matchExact: ep.exact !== false,
    }));
}

// ---------------------------------------------------------------------------
// Adaptadores de cada web
// ---------------------------------------------------------------------------

const DYT = {
  key: 'dyt',
  label: 'DoramasYT',
  supportsMovies: true,
  async search(query) {
    const cards = await dyt.searchShows(query);
    return cards.map((c) => ({ title: c.title, ref: c.slug, poster: c.poster, kind: c.kind }));
  },
  async resolve(candidates, want, ctx = {}) {
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    for (const cand of candidates) {
      const step = { ref: cand.ref, title: cand.title };
      try {
        let meta = null;
        try {
          // eslint-disable-next-line no-await-in-loop
          meta = await dyt.getMeta(cand.ref);
          step.meta = { ok: true, episodes: (meta.videos || []).length };
        } catch (e) {
          step.meta = { ok: false, error: e.message };
          if (!want.movie) throw e;
        }
        const ep = meta
          ? mapEpisode(meta, want, ctx)
          : (want.movie ? { season: 1, episode: 0, exact: true } : null);
        if (!ep) {
          step.episode = { found: false, want: `T${want.season}E${want.episode}` };
          diag.push(step);
          continue;
        }
        step.episode = { season: ep.season, episode: ep.episode, exact: ep.exact !== false };
        // eslint-disable-next-line no-await-in-loop
        const list = await dyt.getStreams(cand.ref, ep.episode, { probe: !!ctx.deepDiag });
        step.detail = list && list.diag ? list.diag : null;
        const out = decorate(list, cand, ep, DYT.label);
        step.hls = out.length;
        diag.push(step);
        if (out.length) return out;
      } catch (e) {
        step.error = e.message;
        diag.push(step);
        log('pipeline', `dyt ${cand.ref}:`, e.message);
      }
    }
    return [];
  },
};

const DFX = {
  key: 'dfx',
  label: 'DoramasFlix',
  supportsMovies: false,
  async search(query) {
    const hits = await dfx.searchShows(query);
    return hits.map((h) => ({ title: h.name, year: h.year, ref: h.slug, poster: h.poster }));
  },
  async resolve(candidates, want, ctx = {}) {
    if (want.movie) return [];
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    for (const cand of candidates) {
      const step = { ref: cand.ref, title: cand.title };
      try {
        // eslint-disable-next-line no-await-in-loop
        const meta = await dfx.getMeta(cand.ref);
        step.meta = { ok: true, episodes: (meta.videos || []).length };
        const ep = mapEpisode(meta, want, ctx);
        if (!ep) {
          step.episode = { found: false, want: `T${want.season}E${want.episode}` };
          diag.push(step);
          continue;
        }
        step.episode = { season: ep.season, episode: ep.episode, exact: ep.exact !== false };
        // eslint-disable-next-line no-await-in-loop
        const list = await dfx.getStreams(cand.ref, ep.season, ep.episode, { probe: !!ctx.deepDiag });
        step.detail = list && list.diag ? list.diag : null;
        const out = decorate(list, cand, ep, DFX.label);
        step.hls = out.length;
        diag.push(step);
        if (out.length) return out;
      } catch (e) {
        step.error = e.message;
        diag.push(step);
        log('pipeline', `dfx ${cand.ref}:`, e.message);
      }
    }
    return [];
  },
};

const ALA = {
  key: 'ala',
  label: 'AsiaLiveAction',
  supportsMovies: false,
  async search(query) {
    const tvs = await ala.searchShows(query);
    return tvs.map((t) => ({
      title: t.title,
      season: t.season,
      ref: { tmdbId: t.tmdbId, season: t.season, slug: t.slug },
      poster: t.poster,
    }));
  },
  /**
   * Atajo exacto: AsiaLiveAction indexa por id de TMDB, así que no hace falta
   * acertar el título. Funciona aunque IMDb use un título distinto al español.
   */
  async resolveByTmdbId(tmdbId, want, ctx = {}) {
    if (want.movie || !tmdbId) return [];
    const season = Number(want.season || 1);
    const episode = Number(want.episode);
    const list = await ala.getStreams(String(tmdbId), season, '', episode, { probe: !!ctx.deepDiag });
    const title = String(ctx.title || '').trim() || `TMDB ${tmdbId}`;
    const cand = { title, ref: { tmdbId: String(tmdbId), season, slug: '' } };
    return decorate(list, cand, { season, episode, exact: true }, ALA.label);
  },
  async resolve(candidates, want, ctx = {}) {
    if (want.movie) return [];
    // Primero la temporada pedida (AsiaLiveAction indexa por temporada).
    const sorted = candidates.slice().sort((a, b) => {
      const am = Number(a.season) === Number(want.season) ? 0 : 1;
      const bm = Number(b.season) === Number(want.season) ? 0 : 1;
      return am - bm;
    });
    const diag = Array.isArray(ctx.diag) ? ctx.diag : [];
    for (const cand of sorted) {
      const step = { ref: cand.ref, title: cand.title };
      try {
        const season = Number(cand.season || want.season || 1);
        // eslint-disable-next-line no-await-in-loop
        const list = await ala.getStreams(cand.ref.tmdbId, season, cand.ref.slug, want.episode, { probe: !!ctx.deepDiag });
        step.detail = list && list.diag ? list.diag : null;
        const ep = { season, episode: want.episode, exact: season === Number(want.season) };
        const out = decorate(list, cand, ep, ALA.label);
        step.hls = out.length;
        diag.push(step);
        if (out.length) return out;
      } catch (e) {
        step.error = e.message;
        diag.push(step);
        log('pipeline', `ala ${cand.ref && cand.ref.tmdbId}:`, e.message);
      }
    }
    return [];
  },
};

const DEFAULT_SOURCES = [DYT, DFX, ALA];

// ---------------------------------------------------------------------------
// Búsqueda + selección
// ---------------------------------------------------------------------------

async function searchSource(source, query, info, want) {
  try {
    const list = await withTimeout(source.search(query), SEARCH_TIMEOUT, `search ${source.key}`);
    const season = want && !want.movie ? want.season : null;
    const ranked = rankMatches(info.names, list, { year: info.year, season });
    const picked = selectMatches(ranked, { max: MAX_PER_SOURCE });
    return {
      source,
      query,
      found: list.length,
      ranked: ranked.slice(0, 5).map((r) => ({ title: r.title, score: Number(r.matchScore.toFixed(2)) })),
      picked,
      error: null,
    };
  } catch (e) {
    return { source, query, found: 0, ranked: [], picked: [], error: e.message };
  }
}

// ---------------------------------------------------------------------------
// Resolución
// ---------------------------------------------------------------------------

/**
 * @param {object} opts
 * @param {string} opts.id            tt1234567 o tt1234567:1:3
 * @param {string} opts.type          'series' | 'movie'
 * @param {number} [opts.budgetMs]    presupuesto global
 * @param {boolean} [opts.fresh]      ignora la caché de resultados
 * @param {Function} [opts.infoProvider]
 * @param {Array} [opts.sources]
 * @returns {Promise<object>} resultado detallado (streams + diagnóstico)
 */
async function resolveStreams({
  id,
  type = 'series',
  budgetMs = 45000,
  fresh = false,
  deepDiag = false,
  infoProvider = imdb.getTitleInfo,
  sources = DEFAULT_SOURCES,
} = {}) {
  const t0 = Date.now();
  const parsed = imdb.parseImdbId(id);
  if (!parsed) {
    return { ok: false, id, reason: 'ID no soportado (se espera ttXXXXXXX o ttXXXXXXX:T:E)', streams: [], ms: 0 };
  }

  const isMovie = type === 'movie';
  const want = {
    movie: isMovie,
    season: isMovie ? null : (parsed.season != null ? parsed.season : 1),
    episode: isMovie ? 0 : (parsed.episode != null ? parsed.episode : 1),
  };

  const cacheKey = `${parsed.imdbId}:${isMovie ? 'movie' : 'series'}:${want.season || 0}:${want.episode}`;
  if (!fresh) {
    const hit = resultCache.get(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  const deadline = t0 + Math.max(15000, Number(budgetMs) || 45000);

  // 1) Título desde IMDb
  let info = null;
  try {
    info = await withTimeout(infoProvider({ imdbId: parsed.imdbId, type: isMovie ? 'movie' : 'series' }), INFO_TIMEOUT, 'info imdb');
  } catch (e) {
    log('pipeline', `info ${parsed.imdbId}:`, e.message);
    return {
      ok: false, id, want, reason: `IMDb: ${e.message}`, streams: [], ms: Date.now() - t0,
    };
  }
  if (!info || !(info.names || []).length) {
    return { ok: false, id, want, reason: 'título no encontrado en IMDb', streams: [], ms: Date.now() - t0 };
  }

  const queries = imdb.queriesFromInfo(info);
  const absolute = info.videos && info.videos.length
    ? imdb.absoluteEpisode(info, want.season, want.episode)
    : null;
  const ctx = { absolute, deepDiag: !!deepDiag, title: (info.names && info.names[0]) || '' };

  const infoOut = {
    imdbId: parsed.imdbId,
    name: info.name,
    names: info.names,
    aliases: info.aliases || [],
    year: info.year || null,
    tmdbId: info.tmdbId || '',
    type: info.type,
    episodes: (info.videos || []).length,
    source: info.source || '',
  };

  // 2) Búsqueda + 3) resolución, consulta por consulta.
  //    Si una consulta encuentra la ficha pero no da HLS, se prueba la siguiente.
  const activeSources = sources.filter((s) => !want.movie || s.supportsMovies !== false);
  const searchLog = [];
  const settled = [];
  let streams = [];
  let anyPick = false;

  // Atajo independiente del título: si conocemos el id de TMDB, AsiaLiveAction
  // puede resolver la ficha directamente. Se lanza ya para que corra en
  // paralelo con las búsquedas y no añada latencia.
  const tmdbId = String((info && info.tmdbId) || '').replace(/\D/g, '');
  const directSources = (!want.movie && tmdbId)
    ? activeSources.filter((s) => typeof s.resolveByTmdbId === 'function')
    : [];
  const directPromise = directSources.length ? Promise.all(directSources.map(async (source) => {
    const started = Date.now();
    const diag = [];
    try {
      const list = await withTimeout(
        source.resolveByTmdbId(tmdbId, want, { ...ctx, diag }),
        Math.max(12000, Math.min(DIRECT_TIMEOUT, deadline - Date.now())),
        `direct ${source.key}`
      );
      return {
        source: source.key, label: source.label, direct: true,
        query: `tmdb:${tmdbId}`, ms: Date.now() - started, streams: list || [], diag,
      };
    } catch (e) {
      return {
        source: source.key, label: source.label, direct: true,
        query: `tmdb:${tmdbId}`, ms: Date.now() - started, error: e.message, streams: [], diag,
      };
    }
  })).catch(() => []) : null;

  for (let qi = 0; qi < Math.min(queries.length, MAX_QUERIES); qi++) {
    const q = queries[qi];
    if (!q) continue;
    // Deja tiempo suficiente para resolver embeds
    if (qi > 0 && Date.now() > deadline - 18000) break;

    // eslint-disable-next-line no-await-in-loop
    const round = await Promise.all(activeSources.map((s) => searchSource(s, q, info, want)));
    searchLog.push(...round.map((r) => ({
      source: r.source.key,
      query: r.query,
      found: r.found,
      ranked: r.ranked,
      picked: r.picked.map((p) => ({ title: p.title, score: Number(p.matchScore.toFixed(2)) })),
      error: r.error,
    })));

    const chosen = round.filter((r) => r.picked.length);
    if (!chosen.length) continue;
    anyPick = true;

    const remaining = Math.max(12000, deadline - Date.now());
    // eslint-disable-next-line no-await-in-loop
    const resolvedRound = await Promise.all(chosen.map(async (pick) => {
      const started = Date.now();
      const diag = [];
      try {
        const list = await withTimeout(
          pick.source.resolve(pick.picked, want, { ...ctx, diag }),
          remaining,
          `resolve ${pick.source.key}`
        );
        return {
          source: pick.source.key,
          label: pick.source.label,
          query: q,
          ms: Date.now() - started,
          streams: list || [],
          diag,
        };
      } catch (e) {
        return {
          source: pick.source.key,
          label: pick.source.label,
          query: q,
          ms: Date.now() - started,
          error: e.message,
          streams: [],
          diag,
        };
      }
    }));
    settled.push(...resolvedRound);
    streams = settled.flatMap((s) => s.streams || []).filter((r) => r && isHlsUrl(r.url));
    if (streams.length) break;
  }

  // Si las búsquedas no dieron HLS, recoger el atajo por TMDB (ya lanzado).
  if (!streams.length && directPromise) {
    const waitMs = Math.max(8000, Math.min(DIRECT_TIMEOUT, deadline - Date.now()));
    const directSettled = await Promise.race([
      directPromise,
      new Promise((resolve) => {
        const t = setTimeout(() => resolve([]), waitMs);
        if (t && typeof t.unref === 'function') t.unref();
      }),
    ]).catch(() => []);
    if (Array.isArray(directSettled) && directSettled.length) {
      settled.push(...directSettled);
      streams = settled.flatMap((x) => x.streams || []).filter((r) => r && isHlsUrl(r.url));
    }
  }

  if (!settled.length) {
    const out = {
      ok: false,
      id,
      want,
      reason: anyPick ? 'las webs no devolvieron HLS' : 'sin coincidencias en las webs',
      info: infoOut,
      queries,
      search: searchLog,
      sources: [],
      streams: [],
      ms: Date.now() - t0,
    };
    return out;
  }

  // 4) Solo HLS, sin duplicados, mejor calidad primero
  const finalStreams = dedupeBy(streams, (r) => String(r.url).split('#')[0])
    .sort((a, b) => (qualityRank(b.quality) - qualityRank(a.quality))
      || String(a.server || '').localeCompare(String(b.server || ''))
      || String(a.source || '').localeCompare(String(b.source || '')))
    .slice(0, 12);
  const out = {
    ok: finalStreams.length > 0,
    id,
    want,
    info: infoOut,
    queries,
    search: searchLog,
    sources: settled.map((s) => ({
      source: s.source,
      label: s.label,
      query: s.query || null,
      direct: !!s.direct,
      ms: s.ms,
      count: (s.streams || []).length,
      error: s.error || null,
      diag: s.diag || [],
    })),
    streams: finalStreams,
    ms: Date.now() - t0,
  };

  if (finalStreams.length) resultCache.set(cacheKey, out);
  log('pipeline', `${id} → ${finalStreams.length} HLS`, `(${infoOut.names[0]} · ${out.ms} ms)`);
  return out;
}

module.exports = {
  resolveStreams,
  DEFAULT_SOURCES,
  DYT,
  DFX,
  ALA,
  decorate,
  resultCache,
  SEARCH_TIMEOUT,
  INFO_TIMEOUT,
};
