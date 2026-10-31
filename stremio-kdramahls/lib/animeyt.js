'use strict';

/**
 * AnimeYT (https://animeyt.cc)
 *
 * WordPress con un catálogo propio en REST (`aniyt/v1`) y un reproductor
 * servido por Mytsumi. Todo el sitio está detrás de un *managed challenge* de
 * Cloudflare para IPs de datacenter, así que las páginas se piden con
 * `getPageFallback` (lector público de respaldo).
 *
 * Rutas
 *   búsqueda   /wp-json/aniyt/v1/catalog/search?q=<texto>   -> {results:[…]}
 *   ficha      /tv/<slug>/                                   (id, episodios)
 *   episodio   /<post-id>/anime/<slug>-capitulo-<N>/
 *   player     https://mytsumi.com/multiplayer/options.php?server=multi&value=…
 *                -> `azakuEncodedURL` (Base64) -> /multiplayer/contenedor.php?id=…
 *                -> `videoTabs` con las URLs reales (OK.ru, Byse, rpmvid…)
 *
 * Se emiten solo los `.m3u8` que el resolvedor común consigue verificar.
 */

const { getPageFallback, postForm } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const {
  stripTags, decodeHtml, absoluteUrl, pMap, qualityFromUrl, log, tagDiag,
} = require('./util');

const SOURCE = 'AnimeYT';

function base() {
  return String(process.env.ANIMEYT_BASE || 'https://animeyt.cc').replace(/\/+$/, '');
}

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const streamCache = new Cache(10 * 60 * 1000, 200);

const readerOpts = { timeoutMs: 9000, reader: true };

async function get(url) {
  return getPageFallback(url, readerOpts);
}

function jsonOf(body) {
  let s = String(body || '').trim();
  // El lector puede envolver el JSON en un <pre> (o devolver Markdown).
  const m = /<pre[^>]*>([\s\S]*?)<\/pre>/i.exec(s);
  if (m) s = m[1];
  s = decodeHtml(s).trim();
  const start = s.search(/[[{]/);
  if (start > 0) s = s.slice(start);
  try {
    return JSON.parse(s);
  } catch (_) {
    return null;
  }
}

function kindOf(type) {
  return /pel[ií]cula|movie/i.test(String(type || '')) ? 'movie' : 'series';
}

/** Resultados de `catalog/search`: `{id,title,type,url,image}`. */
function parseSearch(body) {
  const json = jsonOf(body);
  const rows = Array.isArray(json) ? json : (json && Array.isArray(json.results) ? json.results : []);
  return rows
    .filter((r) => r && r.url)
    .map((r) => ({
      title: stripTags(r.title || r.title_english || ''),
      ref: new URL(r.url, `${base()}/`).pathname,
      poster: r.image || '',
      kind: kindOf(r.type),
      year: null,
      raw: r,
    }))
    .filter((r) => r.title);
}

function parseMeta(html, ref) {
  const s = String(html || '');
  const title = stripTags((/<h1[^>]*>([\s\S]{0,160}?)<\/h1>/i.exec(s) || [])[1]
    || (/(?:og:title|twitter:title)["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1]
    || (/([^/<]+)\/?$/.exec(ref) || [])[1] || '');
  const poster = (/(?:og:image)["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '';
  const animeId = (/data-(?:anime|post)-id=["'](\d+)/i.exec(s) || [])[1] || '';

  const eps = [];
  const seen = new Set();
  const re = /href=["']([^"']*\/(\d+)\/anime\/([a-z0-9-]*?)-capitulo-(\d+)\/?)[^"']*["']/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const url = absoluteUrl(m[1], `${base()}/`);
    const episode = Number(m[4]);
    if (!episode || seen.has(url)) continue;
    seen.add(url);
    eps.push({ season: Number(/temporada-(\d+)/i.exec(url) || [])[1] || 1, episode, url, postId: m[2] });
  }
  eps.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return {
    title: title.replace(/\s+/g, ' ').trim(),
    poster,
    animeId,
    episodes: eps,
    declaredTotal: Number((/(\d+)\s+publicados/i.exec(s) || [])[1]) || null,
  };
}

/** Lista de episodios paginada del tema (si el HTML no trae el que buscamos). */
async function browserEpisodes(animeId, ref) {
  if (!animeId) return [];
  for (const qs of [`anime_id=${animeId}&page=1`, `id=${animeId}&block=1`]) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const p = await get(`${base()}/wp-json/aniyt/v1/anime-episode-browser?${qs}`);
      const json = jsonOf(p.body);
      if (!json || !json.html) continue;
      return parseMeta(json.html, ref).episodes;
    } catch (_) { /* siguiente variante */ }
  }
  return [];
}

async function searchShows(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  return searchCache.getOrSet(`ayt:s:${q.toLowerCase()}`, async () => {
    const p = await get(`${base()}/wp-json/aniyt/v1/catalog/search?q=${encodeURIComponent(q)}`);
    const hits = parseSearch(p.body);
    if (!hits.length) {
      log('animeyt', `sin resultados para "${q}" (${p.body.length} bytes, vía ${p.via || 'directo'})`);
    }
    return hits;
  });
}

async function getMeta(ref) {
  const key = `ayt:m:${ref}`;
  const cached = metaCache.get(key);
  if (cached) return cached;
  const p = await get(`${base()}${ref}`);
  const meta = parseMeta(p.body, ref);
  if (!meta.episodes.length) {
    const more = await browserEpisodes(meta.animeId, ref);
    if (more.length) meta.episodes = more;
  }
  metaCache.set(key, meta);
  return meta;
}

function decodedPlayerUrl(html) {
  const s = String(html || '');
  const b64 = (/azakuEncodedURL\s*=\s*["']([A-Za-z0-9+/=]+)["']/i.exec(s) || [])[1];
  if (b64) {
    try {
      const url = Buffer.from(b64, 'base64').toString('utf8');
      if (/^https?:/i.test(url)) return url;
    } catch (_) { /* nada */ }
  }
  const direct = (/<iframe\b[^>]*\bsrc=["']([^"']+)/i.exec(s) || [])[1]
    || (/<iframe\b[^>]*\bdata-src=["']([^"']+)/i.exec(s) || [])[1];
  return direct && !/about:blank/i.test(direct) ? decodeHtml(direct) : '';
}

/** URLs de los tabs del contenedor de Mytsumi (`videoTabs`). */
function tabsFrom(html) {
  const s = String(html || '');
  const out = [];
  const re = /\{"id":\d+,"container_id":"[^"]*","tab_name":"([^"]*)","url":"([^"]+)"/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const url = decodeHtml(m[2].replace(/\\\//g, '/'));
    if (url && !out.some((x) => x.url === url)) out.push({ server: m[1], url });
  }
  if (!out.length) {
    const plain = s.match(/https?:\/\/[^"'\s<>]+/gi) || [];
    for (const url of plain) {
      if (/\.m3u8/i.test(url) && !out.some((x) => x.url === url)) out.push({ server: '', url });
    }
  }
  return out;
}

async function resolveEisode(epUrl) {
  const page = await get(epUrl);
  const optionsUrl = decodedPlayerUrl(page.body);
  if (!optionsUrl) return { embeds: [], diag: { step: 'episodio', reason: 'sin reproductor' } };
  const options = await get(optionsUrl);
  const containerUrl = decodedPlayerUrl(options.body);
  if (!containerUrl) return { embeds: [], diag: { step: 'options', reason: 'sin contenedor', optionsUrl } };
  const container = await get(containerUrl);
  const tabs = tabsFrom(container.body);
  return { embeds: tabs, diag: { step: 'ok', optionsUrl, containerUrl, tabs: tabs.length } };
}

async function getStreams(ref, want = {}, opts = {}) {
  const W = { season: Number(want.season) || 1, episode: Number(want.episode) || 1 };
  const isMovie = !!want.movie;
  const cacheKey = `ayt:st:${ref}:${isMovie ? 'movie' : `${W.season}x${W.episode}`}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  let epUrl = `${base()}${ref}`;
  if (!isMovie) {
    const meta = await getMeta(ref);
    const ep = meta.episodes.find((e) => e.episode === W.episode && e.season === W.season)
      || meta.episodes.find((e) => e.episode === W.episode);
    if (!ep) {
      return tagDiag([], {
        site: 'animeyt', ref, want: `${W.season}x${W.episode}`, episodes: meta.episodes.length,
        reason: 'episodio no listado',
      });
    }
    epUrl = ep.url;
  }

  const { embeds, diag } = await resolveEisode(epUrl);
  const list = embeds.length
    ? await resolveEmbedList(embeds.map((e) => ({ url: e.url, server: e.server })), {
      referer: epUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
    })
    : [];
  const out = list
    .filter((r) => r && r.url)
    .map((r) => ({
      ...r,
      quality: r.quality || qualityFromUrl(r.url),
      source: SOURCE,
      audio: 'Sub',
      episodeUrl: epUrl,
    }));
  tagDiag(out, {
    site: 'animeyt', ref, want: isMovie ? 'movie' : `${W.season}x${W.episode}`, ...diag, embeds: embeds.length, hls: out.length,
  });
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  base,
  searchShows,
  getMeta,
  getStreams,
  // parsers expuestos para tests
  parseSearch,
  parseMeta,
  decodedPlayerUrl,
  tabsFrom,
};
