'use strict';

/**
 * IDs de Stremio -> ID de IMDb.
 *
 * Hydra resuelve streams a partir de un `tt…[:T:E]`, pero Stremio no siempre
 * usa IMDb como identificador:
 *
 *   Cinemeta / Trakt            tt0903747:1:3
 *   Kitsu (anime)               kitsu:1:5          (episodio absoluto)
 *   MyAnimeList / AniList/AniDB mal:30831:2, anilist:21202:2, anidb:…
 *   TMDB / TVDB                 tmdb:65844:1:2, tvdb:…
 *
 * Si el manifiesto declara solo `idPrefixes: ['tt']`, Stremio NO llama al
 * addon para esos títulos y el usuario ve "sin streams" aunque el servidor
 * funcione. Aquí se declaran todos los prefijos y se traducen al `tt…`
 * equivalente consultando el addon de metadatos que corresponda:
 *
 *   anime  -> https://anime-kitsu.strem.fun/meta/<tipo>/<prefijo>:<id>.json
 *   tmdb   -> https://94c8cb9f702d-tmdb-addon.baby-beamup.club/meta/...
 *   plan B -> búsqueda por título en Cinemeta
 *
 * Con el ID de IMDb ya resuelto se reutiliza el pipeline completo (las 24
 * fuentes, Cinemeta, Embed69, CineHax, etc.) sin tocarlo.
 */

const { Cache } = require('./cache');
const { log } = require('./util');

const KITSU_META = String(process.env.HYDRA_KITSU_META || 'https://anime-kitsu.strem.fun').replace(/\/+$/, '');
const TMDB_META = String(process.env.HYDRA_TMDB_META || 'https://94c8cb9f702d-tmdb-addon.baby-beamup.club').replace(/\/+$/, '');
const CINEMETA = String(process.env.HYDRA_CINEMETA || 'https://v3-cinemeta.strem.io').replace(/\/+$/, '');
const ANIME_PREFIXES = new Set(['kitsu', 'mal', 'anilist', 'anidb']);
const EXTERNAL_PREFIXES = new Set([...ANIME_PREFIXES, 'tmdb', 'tvdb']);
// Varios metadatos en paralelo: el peor caso es UN timeout, no cuatro.
const TIMEOUT_MS = Number(process.env.HYDRA_META_TIMEOUT_MS) || 5000;
const cache = new Cache(24 * 60 * 60 * 1000, 1000);

/** `tt123:1:3`, `kitsu:1:5`, `tmdb:1396:1:2`, … */
function parse(id) {
  const raw = String(id || '').trim();
  const tt = /^(tt\d+)(?::(\d+):(\d+))?$/i.exec(raw);
  if (tt) {
    const season = tt[2] != null ? Number(tt[2]) : null;
    const episode = tt[3] != null ? Number(tt[3]) : null;
    return {
      provider: 'tt', key: tt[1].toLowerCase(),
      season, episode, isEpisode: season != null && episode != null,
    };
  }
  const ext = /^(kitsu|mal|anilist|anidb|tmdb|tvdb):(\d+)(?::(\d+))?(?::(\d+))?$/i.exec(raw);
  if (!ext) return null;
  const a = ext[3] != null ? Number(ext[3]) : null;
  const b = ext[4] != null ? Number(ext[4]) : null;
  // Con tres números es T:E (tmdb/tvdb); con uno es el episodio de Kitsu/MAL.
  const season = b != null ? a : (a != null ? 1 : null);
  const episode = b != null ? b : a;
  return {
    provider: ext[1].toLowerCase(), key: ext[2],
    season, episode, isEpisode: a != null,
  };
}

function compose(parsed, imdbId) {
  const base = String(imdbId || parsed.key).toLowerCase();
  return parsed.isEpisode
    ? `${base}:${parsed.season || 1}:${parsed.episode || 1}`
    : base;
}

function typeHint(type) {
  return type === 'movie' ? 'movie' : 'series';
}

function kindOf(meta, fallback) {
  const t = String((meta && meta.type) || '').toLowerCase();
  if (t === 'movie' || t === 'series') return t;
  return fallback;
}

function normTitle(s) {
  return String(s || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

async function getJson(url, fetchFn) {
  const res = await fetchFn(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Hydra/1.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'sin respuesta'}`);
  return res.json();
}

/** Saca el `tt…` (y T:E) de un objeto `meta` de Stremio. */
function imdbFromMeta(meta, parsed) {
  if (!meta || typeof meta !== 'object') return '';
  const videos = Array.isArray(meta.videos) ? meta.videos : [];
  const root = /^tt\d+$/i.test(String(meta.imdb_id || '')) ? meta.imdb_id
    : /^tt\d+$/i.test(String(meta.id || '')) ? meta.id : '';

  if (parsed.isEpisode) {
    const wanted = Number(parsed.episode);
    const season = Number(parsed.season || 1);
    const video = videos.find((v) => Number(v.season) === season && Number(v.episode) === wanted)
      || videos.find((v) => Number(v.absoluteEpisode) === wanted)
      || videos.find((v) => Number(v.number) === wanted
        && (season === 1 || Number(v.season) === season))
      || videos.find((v) => /^tt\d+:\d+:\d+$/.test(String(v.id || ''))
        && Number(String(v.id).split(':')[2]) === wanted);
    if (video) {
      const vid = String(video.id || '');
      if (/^tt\d+:\d+:\d+$/.test(vid)) return vid;
      const vimdb = /^tt\d+$/i.test(String(video.imdb_id || '')) ? video.imdb_id : root;
      if (vimdb) {
        const s = video.imdbSeason ?? video.season ?? season;
        const e = video.imdbEpisode ?? video.episode ?? wanted;
        return `${vimdb}:${s}:${e}`;
      }
    }
    if (root) return compose(parsed, root);
    return '';
  }
  return root;
}

/** Plan B: si el meta no trae IMDb, busca el título en Cinemeta. */
async function cinemetaId(name, type, fetchFn, parsed) {
  if (!name) return '';
  const kind = typeHint(type);
  const url = `${CINEMETA}/catalog/${kind}/top/search=${encodeURIComponent(name)}.json`;
  const json = await getJson(url, fetchFn);
  const metas = Array.isArray(json.metas) ? json.metas : [];
  const wanted = normTitle(name);
  const hit = metas.find((m) => /^tt\d+$/.test(String(m.id || '')) && normTitle(m.name) === wanted)
    || metas.find((m) => /^tt\d+$/.test(String(m.id || '')) && normTitle(m.name).includes(wanted))
    || metas.find((m) => /^tt\d+$/.test(String(m.id || '')));
  return hit ? compose(parsed, hit.id) : '';
}

function metaUrls(parsed, type) {
  const hint = typeHint(type);
  const tail = `${parsed.provider}%3A${parsed.key}.json`;
  const types = ANIME_PREFIXES.has(parsed.provider)
    ? [...new Set([hint, 'anime', 'series', 'movie'])]
    : [hint, hint === 'movie' ? 'series' : 'movie'];
  const base = ANIME_PREFIXES.has(parsed.provider) ? KITSU_META : TMDB_META;
  return types.map((t) => `${base}/meta/${t}/${tail}`);
}

/**
 * Devuelve `{ id: 'tt…[:T:E]', type, provider, name }` o `null`.
 * `opts.fetchFn` permite inyectar la red en los tests.
 */
async function normalizeId(rawId, type, opts = {}) {
  const parsed = parse(rawId);
  if (!parsed) return null;
  const hint = typeHint(type);
  if (parsed.provider === 'tt') {
    return { id: compose(parsed), type: hint, provider: 'tt', name: '' };
  }
  if (!EXTERNAL_PREFIXES.has(parsed.provider)) return null;

  const key = `${parsed.provider}:${parsed.key}:${parsed.season || 0}:${parsed.episode || 0}:${hint}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const fetchFn = opts.fetchFn || fetch;
  let fallbackName = '';
  let fallbackType = hint;
  const urls = metaUrls(parsed, type);
  const settled = await Promise.allSettled(urls.map((url) => getJson(url, fetchFn)));
  for (let i = 0; i < settled.length; i++) {
    const result = settled[i];
    if (result.status !== 'fulfilled') {
      log('ids', `${parsed.provider}:${parsed.key}`, result.reason?.message || 'sin meta');
      continue;
    }
    const meta = result.value && result.value.meta;
    if (!meta) continue;
    fallbackName = fallbackName || String(meta.name || '');
    fallbackType = kindOf(meta, fallbackType);
    const imdb = imdbFromMeta(meta, parsed);
    if (imdb) {
      const out = {
        id: imdb,
        type: parsed.isEpisode ? 'series' : fallbackType,
        provider: parsed.provider,
        name: fallbackName,
      };
      return cache.set(key, out);
    }
  }

  // El meta existe pero no trae IMDb: buscar por título en Cinemeta.
  if (fallbackName) {
    try {
      const imdb = await cinemetaId(fallbackName, fallbackType, fetchFn, parsed);
      if (imdb) {
        const out = {
          id: imdb,
          type: parsed.isEpisode ? 'series' : fallbackType,
          provider: parsed.provider,
          name: fallbackName,
        };
        return cache.set(key, out);
      }
    } catch (e) {
      log('ids', 'búsqueda Cinemeta:', e.message);
    }
  }
  return null;
}

module.exports = {
  parse, compose, normalizeId, imdbFromMeta, metaUrls,
  ANIME_PREFIXES, EXTERNAL_PREFIXES, cache,
};
