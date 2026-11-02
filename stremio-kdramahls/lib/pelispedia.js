'use strict';

/**
 * Pelispedia (https://pelispedia.is) — WordPress / tema Torofilm.
 *
 * Estructura verificada en vivo (HTML real, 2026-11-02):
 *
 *   buscador   /?s=<título>        -> /pelicula/<slug>/  y  /serie/<slug>/
 *   película   /pelicula/<slug>/   -> 2 iframes:
 *                /?trembed=0&trid=<id>&trtype=1
 *                /?trembed=1&trid=<id>&trtype=1
 *   serie      /serie/<slug>/      -> enlaces a temporadas/episodios; cada
 *                                    episodio publica sus propios iframes.
 *
 * Los iframes `trembed` son páginas del propio sitio: se descargan, se
 * desempaca su JS si hace falta y se extraen HLS/archivos directos. Como plan
 * B se pasan al resolver general de embeds (Filemoon, VOE, StreamWish…).
 *
 * Solo lectura: sin cuentas, sin recorrer el catálogo, sin saltar muros.
 */

const { getPageFallback } = require('./http');
const { Cache } = require('./cache');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl, isMediaUrl, log,
} = require('./util');
const { iframeSrcs } = require('./resolvers');
const dm = require('./directMedia');

const SOURCE = 'Pelispedia';
const KEY = 'ppd';
const streamCache = new Cache(10 * 60 * 1000, 200);

function base() {
  return String(process.env.PELISPEDIA_BASE || 'https://pelispedia.is').replace(/\/+$/, '');
}

function cleanTitle(raw) {
  return decodeHtml(stripTags(String(raw || ''))).replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Tarjetas del buscador: /pelicula/<slug>/ o /serie/<slug>/. */
function parseSearch(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const re = /<a\b[^>]*\bhref=["']?([^"'\s>]*\/(?:pelicula|serie)\/[^"'\s>]+)["']?[^>]*>([\s\S]{0,1500}?)<\/a>/gi;
  const out = [];
  const seen = new Set();
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    let href = decodeHtml(m[1]).split('?')[0];
    if (!href.endsWith('/')) href += '/';
    const url = absoluteUrl(href, pageUrl || `${base()}/`) || '';
    if (!/^https?:\/\//i.test(url) || hostOf(url) !== hostOf(base()) || seen.has(url)) continue;
    const inner = m[2];
    const alt = /<img\b[^>]*\balt=["']([^"']*)["']/i.exec(inner);
    let title = cleanTitle((alt && alt[1]) || stripTags(inner))
      .replace(/^Image\s*/i, '').replace(/\b(?:HD|CAM|720P|1080P)\b/gi, '').trim();
    if (!title) title = cleanTitle(href.split('/').filter(Boolean).pop().replace(/-/g, ' '));
    if (!title) continue;
    const year = (/\b(?:19|20)\d{2}\b/.exec(inner) || [])[0];
    const poster = (/<img\b[^>]*\b(?:data-src|src)=["']?([^"'\s>]+)["']?/i.exec(inner) || [])[1] || '';
    seen.add(url);
    out.push({
      title,
      year: year ? Number(year) : null,
      kind: /\/serie\//i.test(href) ? 'series' : 'movie',
      ref: url,
      poster: /^(?:https?:)?\/\//i.test(poster) ? decodeHtml(poster) : '',
      slug: href.split('/').filter(Boolean).pop() || '',
    });
  }
  return out.slice(0, 30);
}

async function searchShows(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const url = `${base()}/?s=${encodeURIComponent(q)}`;
  const fetchPage = opts.fetchPage || getPageFallback;
  const page = await fetchPage(url, {
    timeoutMs: 12000, referer: `${base()}/`, headers: opts.headers || {},
  });
  return parseSearch(page.body, page.url || url);
}

/** Busca el enlace del episodio pedido en la ficha de la serie. */
function findEpisodeUrl(html, pageUrl = '', want = {}) {
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Math.max(1, Number(want.episode) || 1);
  const s = String(html || '');
  const re = /<a\b([^>]*\bhref=["']([^"']+)["'][^>]*)>([\s\S]{0,300}?)<\/a>/gi;
  const patterns = [
    new RegExp(`temporada[^0-9]{0,12}${season}[^0-9]{0,20}(?:episodio|capitulo)[^0-9]{0,12}${episode}\\b`, 'i'),
    new RegExp(`\\b${season}\\s*x\\s*0*${episode}\\b`, 'i'),
    new RegExp(`\\bs0*${season}\\s*e0*${episode}\\b`, 'i'),
    new RegExp(`\\b0*${episode}\\b`, 'i'),
  ];
  let m;
  let fallback = '';
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const href = decodeHtml(m[2]).replace(/&amp;/g, '&');
    if (!/\/(?:episodio|capitulo|temporada|player|ver)\//i.test(href) && !/trembed/i.test(href)) continue;
    const url = absoluteUrl(href, pageUrl) || '';
    if (!/^https?:\/\//i.test(url)) continue;
    const text = `${stripTags(m[3])} ${href}`;
    if (!fallback) fallback = url;
    if (patterns.slice(0, 3).some((p) => p.test(text))) return url;
  }
  return fallback;
}

/** Iframes `trembed` de una ficha (src o data-src, con entidades HTML). */
function parsePlayers(html, pageUrl = '') {
  const srcs = iframeSrcs(String(html || ''), pageUrl);
  const out = [];
  for (const u of srcs) {
    const clean = decodeHtml(u).replace(/&amp;/g, '&');
    if (!/trembed|trid=|player|embed/i.test(clean)) continue;
    if (!out.includes(clean)) out.push(clean);
  }
  // Algunos temas solo ponen el enlace en un <a> "Ver película".
  for (const m of String(html || '').matchAll(/\b(?:href|data-url)\s*=\s*["']([^"']*(?:trembed|trid=)[^"']*)["']/gi)) {
    const clean = decodeHtml(absoluteUrl(m[1], pageUrl) || '').replace(/&amp;/g, '&');
    if (/^https?:/i.test(clean) && !out.includes(clean)) out.push(clean);
  }
  return out.slice(0, 4);
}

/**
 * @param {string} ref   URL de /pelicula/<slug>/ o /serie/<slug>/
 * @param {object} want  { movie, season, episode }
 * @param {object} opts  { probe, fetchPage }
 */
async function getStreams(ref, want = {}, opts = {}) {
  const diag = {
    site: KEY, ref: ref || null, page: null, bytes: 0,
    players: 0, videos: 0, reason: null,
  };
  if (!ref) { diag.reason = 'sin ficha'; return dm.tagDiag([], diag); }
  const fetchPage = opts.fetchPage || getPageFallback;
  const cacheKey = `${KEY}:${ref}:${want.movie ? 'm' : `s${want.season || 1}e${want.episode || 1}`}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  let pageUrl = String(ref);
  let body = '';
  try {
    const page = await fetchPage(pageUrl, { timeoutMs: 12000, referer: `${base()}/` });
    body = page.body || '';
    pageUrl = page.url || pageUrl;
    diag.bytes = body.length;
    if (!want.movie) {
      const epUrl = findEpisodeUrl(body, pageUrl, want);
      if (epUrl && epUrl !== pageUrl) {
        // eslint-disable-next-line no-await-in-loop
        const ep = await fetchPage(epUrl, { timeoutMs: 12000, referer: pageUrl });
        body = ep.body || body;
        pageUrl = ep.url || epUrl;
        diag.bytes = body.length;
      }
    }
  } catch (e) {
    diag.pageError = e.message;
    log(KEY, `ficha ${ref}:`, e.message);
  }
  diag.page = pageUrl;

  const players = parsePlayers(body, pageUrl);
  diag.players = players.length;
  const out = [];
  const meta = {
    source: SOURCE, audio: 'Latino', referer: pageUrl,
    headers: { Referer: pageUrl, Origin: `${base()}` },
  };
  const texts = [body];
  for (const hit of dm.collectMedia(texts, pageUrl)) out.push(dm.mediaResult(hit, meta));

  for (const player of players) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const p = await fetchPage(player, { timeoutMs: 10000, referer: pageUrl });
      const list = dm.scanTexts(p.body || '');
      texts.push(...list);
      for (const hit of dm.collectMedia(list, p.url || player)) {
        out.push(dm.mediaResult(hit, { ...meta, referer: p.url || player }));
      }
    } catch (e) {
      log(KEY, `player ${player}:`, e.message);
    }
  }

  const nested = dm.collectEmbedUrls(texts, pageUrl)
    .filter((u) => !players.includes(u));
  out.push(...await dm.resolveEmbeds(nested, meta, {
    budgetMs: Number(opts.budgetMs) || 6000, probe: !!opts.probe,
  }));

  // Dedupe por URL conservando la mejor calidad.
  const seen = new Map();
  for (const r of out) {
    const k = String(r.url).split('#')[0];
    if (!seen.has(k)) seen.set(k, r);
  }
  const results = [...seen.values()];
  diag.videos = results.length;
  diag.note = results.length
    ? `${results.filter((r) => isHlsUrl(r.url)).length} HLS · ${results.filter((r) => isMediaUrl(r.url) && !isHlsUrl(r.url)).length} archivos directos`
    : 'sin vídeo directo en los reproductores';
  dm.tagDiag(results, diag);
  if (results.length) streamCache.set(cacheKey, results);
  return results;
}

module.exports = {
  SOURCE, KEY, base, cleanTitle, parseSearch, searchShows,
  findEpisodeUrl, parsePlayers, getStreams, streamCache,
};
