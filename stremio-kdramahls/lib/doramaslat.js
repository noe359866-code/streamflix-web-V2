'use strict';

/**
 * DoramasLat (https://doramaslat.com)
 *
 * WordPress + tema **Dooplay**, con el reproductor clásico del tema.
 *
 * Rutas
 *   búsqueda   /?s=<texto>                        -> tarjetas /tvshows/<slug>/ y /movies/<slug>/
 *   serie      /tvshows/<slug>/                   -> enlaces /episodes/<slug>-<S>x<E>/
 *   película   /movies/<slug>/
 *   episodio   /episodes/<slug>-<S>x<E>/
 *
 * Reproductores
 *   <li class="dooplay_player_option" data-post data-nume data-type>
 *   POST /wp-admin/admin-ajax.php  action=doo_player_ajax&post=…&nume=…&type=…
 *     -> {"embed_url": "<iframe src=\"//ok.ru/videoembed/…\">"}
 *
 * El `nume` numérico es OK.ru (HLS verificado); el resto de opciones se
 * intentan igualmente y se descartan si no dan `.m3u8`.
 */

const { getPageFallback, postForm } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const { parsePlayerOptions, embedUrlFrom } = require('./detodopeliculas');
const {
  stripTags, decodeHtml, absoluteUrl, qualityFromUrl, log, tagDiag,
} = require('./util');

const SOURCE = 'DoramasLat';

function base() {
  return String(process.env.DORAMASLAT_BASE || 'https://doramaslat.com').replace(/\/+$/, '');
}

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const streamCache = new Cache(10 * 60 * 1000, 200);

function makeRef(kind, slug) {
  return `${kind}:${String(slug || '').replace(/^\/+|\/+$/g, '')}`;
}

function parseRef(ref) {
  const m = /^(series|movie):(.+)$/.exec(String(ref || ''));
  return m ? { kind: m[1], slug: m[2] } : { kind: 'series', slug: String(ref || '') };
}

function pageUrlFor({ kind, slug }) {
  return `${base()}/${kind === 'movie' ? 'movies' : 'tvshows'}/${slug}/`;
}

/** Tarjetas del buscador (`article` de Dooplay). */
function parseSearch(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href=["'](?:https?:\/\/[^"']+)?\/(tvshows|movies)\/([a-z0-9][a-z0-9-]*)\/["'][^>]*>([\s\S]{0,500}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const kind = m[1] === 'movies' ? 'movie' : 'series';
    const slug = m[2];
    if (seen.has(`${kind}:${slug}`)) continue;
    const block = m[3] || '';
    const title = stripTags((/alt=["']([^"']{2,140})["']/i.exec(block) || [])[1])
      || stripTags((/class=["'][^"']*(?:title|entry-title)[^"']*["'][^>]*>([\s\S]{0,140}?)</i.exec(block) || [])[1])
      || stripTags(block).slice(0, 90);
    if (!title || title.length < 2) continue;
    seen.add(`${kind}:${slug}`);
    out.push({
      title: title.replace(/\s+/g, ' ').trim()
        .replace(/\s*[–|-]\s*(?:doramas? latino|pel[ií]cula en espa[nñ]ol latino).*$/i, '')
        .replace(/\s*[–|-]\s*$/, ''),
      ref: makeRef(kind, slug),
      kind,
      poster: (/src=["']([^"']+\.(?:webp|jpe?g|png))["']/i.exec(block) || [])[1] || '',
    });
  }
  return out;
}

function parseMeta(html, ref) {
  const s = String(html || '');
  const { kind } = parseRef(ref);
  const title = stripTags((/<h1[^>]*>([\s\S]{0,160}?)<\/h1>/i.exec(s) || [])[1]
    || (/(?:og:title)["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '');
  const poster = (/(?:og:image)["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '';
  const eps = [];
  const seen = new Set();
  const re = /href=["']([^"']*\/episodes\/[^"']*?-(\d{1,2})x(\d{1,3})\/?)["']/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const url = absoluteUrl(m[1], `${base()}/`);
    if (seen.has(url)) continue;
    seen.add(url);
    eps.push({ season: Number(m[2]) || 1, episode: Number(m[3]), url });
  }
  eps.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return {
    title: title.replace(/\s+/g, ' ').trim().replace(/\s*[–|-]\s*DORAMAS LATINO.*$/i, ''),
    poster,
    kind,
    episodes: eps,
  };
}

async function openOption(opt, referer) {
  const body = [
    'action=doo_player_ajax',
    `post=${encodeURIComponent(opt.post)}`,
    `nume=${encodeURIComponent(opt.nume)}`,
    `type=${encodeURIComponent(opt.type)}`,
  ].join('&');
  const r = await postForm(`${base()}/wp-admin/admin-ajax.php`, body, {
    referer,
    timeoutMs: 12000,
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });
  const text = String(r.text || '');
  try {
    const json = JSON.parse(text);
    const url = embedUrlFrom(json.embed_url || json.embedUrl || json.url || json.src || '');
    if (url) return url;
    if (json.embed_url) return embedUrlFrom(String(json.embed_url));
  } catch (_) { /* html suelto */ }
  return embedUrlFrom(text);
}

async function searchShows(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  return searchCache.getOrSet(`lat:s:${q.toLowerCase()}`, async () => {
    const p = await getPageFallback(`${base()}/?s=${encodeURIComponent(q)}`, { timeoutMs: 12000 });
    return parseSearch(p.body);
  });
}

async function getMeta(ref) {
  const key = `lat:m:${ref}`;
  const cached = metaCache.get(key);
  if (cached) return cached;
  const p = await getPageFallback(pageUrlFor(parseRef(ref)), { timeoutMs: 14000 });
  const meta = parseMeta(p.body, ref);
  metaCache.set(key, meta);
  return meta;
}

async function getStreams(ref, want = {}, opts = {}) {
  const { kind, slug } = parseRef(ref);
  const W = { season: Number(want.season) || 1, episode: Number(want.episode) || 1 };
  const cacheKey = `lat:st:${ref}:${W.season}x${W.episode}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  let pageUrl = pageUrlFor({ kind, slug });
  if (kind === 'series') {
    const meta = await getMeta(ref);
    const ep = meta.episodes.find((e) => e.season === W.season && e.episode === W.episode)
      || meta.episodes.find((e) => e.episode === W.episode);
    if (!ep) {
      return tagDiag([], {
        site: 'doramaslat', ref, want: `${W.season}x${W.episode}`,
        episodes: meta.episodes.length, reason: 'episodio no listado',
      });
    }
    pageUrl = ep.url;
  }

  const page = await getPageFallback(pageUrl, { timeoutMs: 14000 });
  const options = parsePlayerOptions(page.body);
  const embeds = [];
  for (const opt of options.slice(0, 5)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const url = await openOption(opt, pageUrl);
      if (url) embeds.push({ url, server: opt.server, lang: opt.lang });
    } catch (e) {
      log('doramaslat', `${ref} nume=${opt.nume}:`, e.message);
    }
  }

  const list = embeds.length
    ? await resolveEmbedList(embeds, { referer: pageUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe })
    : [];
  const out = list
    .filter((r) => r && r.url)
    .map((r) => ({
      ...r,
      quality: r.quality || qualityFromUrl(r.url),
      source: SOURCE,
      audio: 'Latino',
      episodeUrl: pageUrl,
    }));
  tagDiag(out, {
    site: 'doramaslat', ref, pageUrl, options: options.length, embeds: embeds.length, hls: out.length,
  });
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  base,
  makeRef,
  parseRef,
  pageUrlFor,
  searchShows,
  getMeta,
  getStreams,
  parseSearch,
  parseMeta,
};
