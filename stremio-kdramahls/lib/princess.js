'use strict';

/**
 * DoramasPrincess (https://www.doramasprincess.com)
 *
 * Aplicación PHP con motor propio (`/app/theme/...`). Sirve **series** (y tiene
 * un apartado de películas, pero sin URLs estables que hayamos podido
 * verificar, así que de momento se anuncia solo para series).
 *
 * Rutas
 *   búsqueda   /search/<texto>                       -> tarjetas /serie/<slug>-<id>
 *   ficha      /serie/<slug>-<id>                    -> temporadas y episodios
 *   episodio   /serie/<slug>-<id>-<S>-season-<E>-episode
 *   player     POST /ajax/embed  id=<data-embed>     -> "<iframe src=…>"
 *
 * El HTML del episodio no trae iframes: pinta una lista de reproductores
 * (`data-embed` + nombre + idioma) y el embed real se pide por AJAX. Ese
 * endpoint no pide token ni sesión.
 */

const { getPageFallback, postForm } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const {
  stripTags, decodeHtml, absoluteUrl, hostOf, qualityFromUrl, log, tagDiag,
} = require('./util');

const SOURCE = 'DoramasPrincess';

function base() {
  return String(process.env.PRINCESS_BASE || 'https://www.doramasprincess.com').replace(/\/+$/, '');
}

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const streamCache = new Cache(10 * 60 * 1000, 200);

/** Tarjetas del buscador: `/serie/<slug>-<id>`. */
function parseSearch(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /href=["']((?:https?:\/\/[^"']+)?\/serie\/[a-z0-9][a-z0-9-]*-\d+)["']([\s\S]{0,400}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const path = new URL(m[1], `${base()}/`).pathname;
    if (seen.has(path)) continue;
    const block = m[2] || '';
    const title = stripTags((/alt=["']([^"']{2,120})["']/i.exec(block) || [])[1]
      || (/(?:class=["'][^"']*(?:title|name)[^"']*["'][^>]*>)([^<]{2,120})/i.exec(block) || [])[1]
      || '');
    if (!title) continue;
    seen.add(path);
    out.push({
      title: title.replace(/\s+/g, ' ').trim(),
      ref: path,
      poster: (/data-src=["']([^"']+)["']/i.exec(block) || /src=["']([^"']+\.(?:webp|jpe?g|png))["']/i.exec(block) || [])[1] || '',
      kind: 'series',
    });
  }
  return out;
}

/** Episodios: `/serie/<slug>-<id>-<S>-season-<E>-episode`. */
function parseMeta(html, ref) {
  const s = String(html || '');
  const title = stripTags((/<h1[^>]*>([\s\S]{0,160}?)<\/h1>/i.exec(s) || [])[1]
    || (/(?:og:title)["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '');
  const poster = (/(?:og:image)["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '';
  const eps = [];
  const seen = new Set();
  const re = /href=["']([^"']*-(\d+)-season-(\d+)-episode)["']/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const url = absoluteUrl(m[1], `${base()}/`);
    if (seen.has(url)) continue;
    seen.add(url);
    eps.push({ season: Number(m[3]) || 1, episode: Number(m[2]), url });
  }
  eps.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return {
    title: title.replace(/\s+/g, ' ').trim().replace(/^Ver\s+/i, ''),
    poster,
    episodes: eps,
  };
}

/** Reproductores declarados en el episodio: `{id, server, lang}`. */
function parseServers(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<button\b([^>]*\bdata-embed=["'](\d+)["'][^>]*)>([\s\S]{0,240}?)<\/button>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const id = m[2];
    if (seen.has(id)) continue;
    seen.add(id);
    const name = stripTags((/class=["'][^"']*\bname\b[^"']*["'][^>]*>([\s\S]{0,80}?)</i.exec(m[3]) || [])[1] || '');
    const lang = stripTags((/class=["'][^"']*\blanguage\b[^"']*["'][^>]*>([\s\S]{0,60}?)</i.exec(m[3]) || [])[1] || '');
    out.push({ id, server: name || `Servidor ${id}`, lang });
  }
  return out;
}

async function embedOf(id) {
  try {
    const r = await postForm(`${base()}/ajax/embed`, { id }, {
      referer: `${base()}/`, timeoutMs: 12000, headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    return String(r.body || '');
  } catch (_) {
    return '';
  }
}

async function searchShows(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  return searchCache.getOrSet(`prs:s:${q.toLowerCase()}`, async () => {
    const p = await getPageFallback(`${base()}/search/${encodeURIComponent(q)}`, { timeoutMs: 12000 });
    return parseSearch(p.body);
  });
}

async function getMeta(ref) {
  const key = `prs:m:${ref}`;
  const cached = metaCache.get(key);
  if (cached) return cached;
  const p = await getPageFallback(`${base()}${ref}`, { timeoutMs: 12000 });
  const meta = parseMeta(p.body, ref);
  metaCache.set(key, meta);
  return meta;
}

async function getStreams(ref, want = {}, opts = {}) {
  const W = { season: Number(want.season) || 1, episode: Number(want.episode) || 1 };
  const cacheKey = `prs:st:${ref}:${W.season}x${W.episode}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  const epUrl = `${base()}${ref}-${W.episode}-season-${W.season}-episode`;
  const page = await getPageFallback(epUrl, { timeoutMs: 14000 });
  const servers = parseServers(page.body);
  if (!servers.length) {
    return tagDiag([], { site: 'princess', ref, epUrl, reason: 'sin reproductores en el episodio' });
  }

  const embeds = [];
  for (const srv of servers.slice(0, 6)) {
    // eslint-disable-next-line no-await-in-loop
    const html = await embedOf(srv.id);
    const src = (/<iframe\b[^>]*\bsrc=["']([^"']+)/i.exec(html) || /https?:\/\/[^\s"'<>]+/i.exec(html) || [])[1];
    if (!src) continue;
    const url = src.startsWith('//') ? `https:${src}` : decodeHtml(src);
    if (/^https?:/i.test(url)) embeds.push({ url, server: srv.server, lang: srv.lang });
  }

  const list = embeds.length
    ? await resolveEmbedList(embeds, { referer: epUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe })
    : [];
  const out = list
    .filter((r) => r && r.url)
    .map((r) => ({
      ...r,
      quality: r.quality || qualityFromUrl(r.url),
      source: SOURCE,
      audio: r.audio || 'Sub',
      episodeUrl: epUrl,
    }));
  tagDiag(out, { site: 'princess', ref, epUrl, servers: servers.length, embeds: embeds.length, hls: out.length });
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  base,
  searchShows,
  getMeta,
  getStreams,
  parseSearch,
  parseMeta,
  parseServers,
};
