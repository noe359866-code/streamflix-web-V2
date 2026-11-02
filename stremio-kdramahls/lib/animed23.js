'use strict';

/**
 * AnimeD23 (https://animed23.com) — anime sub/lat/cast.
 *
 * Estructura verificada en vivo (HTML real, 2026-11-02):
 *
 *   buscador   /?s=<título>                  -> /anime/<slug>/
 *   ficha      /anime/<slug>/                -> /capitulo/<slug>-ep-<N>/
 *   episodio   /capitulo/<slug>-ep-<N>/      -> iframe
 *                https://animed23.online/container.php?id=D23-<hash>
 *   container  /container.php?id=…           -> `data-player-url` con MP4
 *                directo (archive.org) y enlaces <a> a MP4 (fireload),
 *                además de servidores de descarga (MEGA, Gofile, Byse).
 *
 * Solo se entregan URLs de vídeo directas (HLS/MP4/MKV/…), que Stremio
 * reproduce como `url`. Los servidores de descarga no son streams y se
 * descartan. No se crean cuentas ni se precarga el catálogo.
 */

const { getPageFallback } = require('./http');
const { Cache } = require('./cache');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl, isMediaUrl, log,
} = require('./util');
const dm = require('./directMedia');

const SOURCE = 'AnimeD23';
const KEY = 'd23';
const streamCache = new Cache(10 * 60 * 1000, 200);

function base() {
  return String(process.env.ANIMED23_BASE || 'https://animed23.com').replace(/\/+$/, '');
}
function playerBase() {
  return String(process.env.ANIMED23_PLAYER_BASE || 'https://animed23.online').replace(/\/+$/, '');
}

function cleanTitle(raw) {
  return decodeHtml(stripTags(String(raw || ''))).replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Tarjetas del buscador (`/anime/<slug>/`, a veces con atributo title). */
function parseSearch(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const re = /<a\b([^>]*\bhref=["']?([^"'\s>]*\/anime\/[^"'\s>]+)["']?[^>]*)>([\s\S]{0,900}?)<\/a>/gi;
  const out = [];
  const seen = new Set();
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    let href = decodeHtml(m[2]).split('?')[0];
    if (!href.endsWith('/')) href += '/';
    if (/\/anime\/$/.test(href)) continue; // enlace al catálogo, no ficha
    const url = absoluteUrl(href, pageUrl || `${base()}/`) || '';
    if (!/^https?:\/\//i.test(url) || hostOf(url) !== hostOf(base()) || seen.has(url)) continue;
    const attrs = m[1];
    const inner = m[3];
    const attrTitle = /\btitle=["']([^"']+)["']/i.exec(attrs);
    const alt = /<img\b[^>]*\balt=["']([^"']*)["']/i.exec(inner);
    let title = cleanTitle((attrTitle && attrTitle[1]) || (alt && alt[1]) || stripTags(inner));
    if (!title) title = cleanTitle(href.split('/').filter(Boolean).pop().replace(/-/g, ' '));
    if (!title) continue;
    const poster = (/<img\b[^>]*\b(?:data-src|src)=["']?([^"'\s>]+)["']?/i.exec(inner) || [])[1] || '';
    seen.add(url);
    out.push({
      title,
      year: null,
      // Cada temporada suele ser una ficha distinta; el ranking por título
      // decide cuándo usar la de "Temporada 2", etc.
      kind: /pelicula|movie|ova/i.test(href) ? 'movie' : 'series',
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

/** Enlace del episodio pedido en la ficha del anime. */
function findEpisodeUrl(html, pageUrl = '', want = {}) {
  const n = want.movie ? 1 : Math.max(1, Number(want.episode) || 1);
  const s = String(html || '');
  const re = /\/capitulo\/[^"'\s>]+-ep-(\d+)\//gi;
  let m;
  let fallback = '';
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const url = absoluteUrl(m[0], pageUrl) || '';
    if (!/^https?:\/\//i.test(url)) continue;
    if (!fallback) fallback = url;
    if (Number(m[1]) === n) return url;
  }
  return '';
}

function episodeUrl(ref, want = {}) {
  const slug = String(ref || '').split('?')[0].split('/').filter(Boolean).pop();
  const n = want.movie ? 1 : Math.max(1, Number(want.episode) || 1);
  return slug ? `${base()}/capitulo/${slug}-ep-${n}/` : '';
}

/** iframe del reproductor (container.php) en la página del episodio. */
function containerUrl(html, pageUrl = '') {
  const s = String(html || '');
  const m = /https?:\/\/[^"'\s<>]*container\.php\?id=[^"'\s<>&]+(?:&[^"'\s<>]*)?/i.exec(s)
    || /\b(?:src|href|data-src)=["']([^"']*container\.php[^"']*)["']/i.exec(s);
  if (!m) return '';
  const raw = decodeHtml(m[0].startsWith('http') ? m[0] : m[1]).replace(/&amp;/g, '&');
  const u = dm.normalizeUrl(raw, pageUrl);
  if (!u) return '';
  return u.includes('open=') ? u : `${u}${u.includes('?') ? '&' : '?'}open=1`;
}

/**
 * @param {string} ref   URL de /anime/<slug>/
 * @param {object} want  { movie, season, episode }
 * @param {object} opts  { probe, fetchPage }
 */
async function getStreams(ref, want = {}, opts = {}) {
  const diag = {
    site: KEY, ref: ref || null, episodePage: null, container: null,
    bytes: 0, videos: 0, reason: null,
  };
  if (!ref) { diag.reason = 'sin ficha'; return dm.tagDiag([], diag); }
  const fetchPage = opts.fetchPage || getPageFallback;
  const cacheKey = `${KEY}:${ref}:${want.movie ? 'm' : `e${want.episode || 1}`}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  // 1) Ficha del anime -> enlace exacto del episodio.
  let epUrl = episodeUrl(ref, want);
  try {
    const page = await fetchPage(String(ref), { timeoutMs: 12000, referer: `${base()}/` });
    const found = findEpisodeUrl(page.body, page.url || String(ref), want);
    if (found) epUrl = found;
  } catch (e) {
    log(KEY, `ficha ${ref}:`, e.message);
  }
  diag.episodePage = epUrl;

  // 2) Página del episodio -> iframe container.php.
  let container = '';
  let epBody = '';
  try {
    const ep = await fetchPage(epUrl, { timeoutMs: 12000, referer: String(ref) });
    epBody = ep.body || '';
    container = containerUrl(epBody, ep.url || epUrl);
  } catch (e) {
    diag.episodeError = e.message;
    log(KEY, `episodio ${epUrl}:`, e.message);
  }
  diag.container = container || null;

  const out = [];
  const meta = {
    source: SOURCE, audio: 'Sub Español',
    referer: container || epUrl,
    headers: { Referer: `${playerBase()}/` },
  };
  const texts = dm.scanTexts(epBody);
  for (const hit of dm.collectMedia(texts, epUrl)) out.push(dm.mediaResult(hit, meta));

  // 3) container.php: MP4 directos en data-player-url y en <a href>.
  if (container) {
    try {
      const p = await fetchPage(container, { timeoutMs: 12000, referer: epUrl });
      const list = dm.scanTexts(p.body || '');
      texts.push(...list);
      diag.bytes = (p.body || '').length;
      for (const hit of dm.collectMedia(list, p.url || container)) {
        out.push(dm.mediaResult(hit, { ...meta, referer: p.url || container }));
      }
    } catch (e) {
      diag.containerError = e.message;
      log(KEY, `container ${container}:`, e.message);
    }
  }

  // Los `data-player-url` que sean páginas (no archivos) se resuelven como
  // embeds; los servidores de descarga (MEGA/Gofile) no aportan streams.
  const extra = dm.collectEmbedUrls(texts, epUrl)
    .filter((u) => !/container\.php|mega\.nz|gofile\.io|bysesukior|fireload/i.test(u));
  out.push(...await dm.resolveEmbeds(extra, meta, {
    budgetMs: Number(opts.budgetMs) || 5000, probe: !!opts.probe,
  }));

  const seen = new Map();
  for (const r of out) {
    const k = String(r.url).split('#')[0];
    if (!seen.has(k)) seen.set(k, r);
  }
  const results = [...seen.values()];
  diag.videos = results.length;
  diag.note = results.length
    ? `${results.filter((r) => isHlsUrl(r.url)).length} HLS · ${results.filter((r) => isMediaUrl(r.url) && !isHlsUrl(r.url)).length} archivos directos`
    : 'sin vídeo directo en el reproductor';
  dm.tagDiag(results, diag);
  if (results.length) streamCache.set(cacheKey, results);
  return results;
}

module.exports = {
  SOURCE, KEY, base, playerBase, cleanTitle, parseSearch, searchShows,
  findEpisodeUrl, episodeUrl, containerUrl, getStreams, streamCache,
};
