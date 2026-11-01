'use strict';

/**
 * FreePelis (https://freepelis.com) — catálogo Pelisplus + enlace externo.
 *
 * Cómo está hecho el sitio (verificado en vivo, 2026-11-01):
 *
 *   buscador   /?s=<título>                  -> tarjetas /pelicula/<slug>_<id>/
 *                                              y /serie/<slug>_U<tmdbId>/
 *   película   /pelicula/<slug>_<id>/?vod=1080p
 *   episodio   /serie/<slug>_U<id>/temporada/<T>/capitulo/<E>/?vod=1080p
 *
 * IMPORTANTE: la página del reproductor NO publica HLS. Solo trae `<source>`
 * con un MP4 de muestra (`streamx.me/...` o `/videos/netflix.mp4`), un script
 * de anuncios y un muro de registro que pausa el vídeo a los 4-10 s
 * (`#mdlregister`). No hay `data-url`, ni iframes de servidores, ni `.m3u8`.
 * El addon es "solo HLS" y descarta MP4, así que FreePelis no puede aportar
 * streams reproducibles tal como está.
 *
 * Por eso este módulo hace dos cosas, y las dos son honestas:
 *   1) Parsea igualmente la ficha del player (fuentes, `player.src`, iframes y
 *      `data-url`) y resuelve embeds con `resolveEmbedList`. Si el sitio llega
 *      a publicar `.m3u8`, el proveedor funcionará sin tocar el pipeline.
 *   2) Devuelve SIEMPRE un resultado `kind: 'external'` con `externalUrl`
 *      apuntando a la ficha del reproductor. Stremio lo abre en el navegador y
 *      la web lo muestra como enlace externo ("Abrir en FreePelis"). Se puede
 *      desactivar con `FREEPELIS_EXTERNAL=0`.
 *
 * No se recorre el catálogo, no se crean cuentas y no se intenta saltar el
 * muro de registro: el proveedor solo construye/enlaza la ficha pública.
 */

const { getPageFallback } = require('./http');
const { resolveEmbedList } = require('./resolvers');
const { Cache } = require('./cache');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl,
  qualityFromUrl, prettyServer, log, tagDiag,
} = require('./util');

const SOURCE = 'FreePelis';
const KEY = 'fpl';
const streamCache = new Cache(10 * 60 * 1000, 200);

function base() {
  return String(process.env.FREEPELIS_BASE || 'https://freepelis.com').replace(/\/+$/, '');
}

/** El enlace externo se puede apagar sin quitar la fuente. */
function externalEnabled() {
  return !/^(0|false|no|off)$/i.test(String(process.env.FREEPELIS_EXTERNAL ?? '1'));
}

/** Quita el boilerplate de los `alt` ("Ver X Online ... Pelisplus HD"). */
function cleanTitle(raw) {
  let t = decodeHtml(String(raw || '')).trim();
  t = t.replace(/^ver\s+/i, '').split(/\s+Online\b/i)[0];
  t = stripTags(t).replace(/\s+/g, ' ').replace(/[|\u00b7].*$/, '').trim();
  return t.slice(0, 120);
}

/**
 * Tarjetas del buscador. El HTML va minificado y con atributos sin comillas,
 * así que el regex acepta `href=/pelicula/...` y comillas opcionales.
 */
function parseSearch(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const re = /<a\b[^>]*\bhref=["']?([^"'\s>]*\/(?:pelicula|serie)\/[^"'\s>]+)["']?[^>]*>([\s\S]{0,2000}?)<\/a>/gi;
  const out = [];
  const seen = new Set();
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    let href = m[1].replace(/&amp;/g, '&').split('?')[0];
    if (!href.endsWith('/')) href += '/';
    const url = absoluteUrl(href, pageUrl || `${base()}/`) || '';
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    // Solo fichas del propio sitio (evita enlaces a dominios de anuncios).
    if (hostOf(url) !== hostOf(base())) continue;
    const inner = m[2];
    const alt = /<img\b[^>]*\balt=["']([^"']*)["']/i.exec(inner)
      || /\balt=["']([^"']*)["']/i.exec(inner);
    let title = cleanTitle((alt && alt[1]) || stripTags(inner));
    if (!title) {
      const slug = href.split('/').filter(Boolean).pop() || '';
      title = slug.split('_')[0].replace(/-/g, ' ').trim();
    }
    if (!title) continue;
    const year = (/\b((?:19|20)\d{2})\b/.exec(inner) || [])[1];
    // LazyLoad: `src` es un SVG placeholder y `data-src` es el póster real.
    let poster = '';
    for (const img of inner.matchAll(/<img\b[^>]*>/gi)) {
      for (const attr of img[0].matchAll(/\b(?:data-src|src)=["']?([^"'\s>]+)["']?/gi)) {
        if (/^data:/i.test(attr[1])) continue;
        poster = attr[1];
      }
    }
    seen.add(url);
    out.push({
      title,
      year: year ? Number(year) : null,
      kind: /\/serie\//i.test(href) ? 'series' : 'movie',
      ref: url,
      poster,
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

/** URL pública del reproductor (sin `?vod` = ficha normal). */
function playerUrl(ref, want = {}) {
  const clean = String(ref || '').split('?')[0].replace(/\/+$/, '');
  if (!clean) return '';
  const movie = !!want.movie;
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Math.max(1, Number(want.episode) || 1);
  const path = movie
    ? `${clean}/`
    : `${clean}/temporada/${season}/capitulo/${episode}/`;
  return `${path}?vod=1080p`;
}

function detailUrl(ref, want = {}) {
  return playerUrl(ref, want).replace(/\?vod=1080p$/, '');
}

const SKIP_HOST = /(youtube|youtu\.be|facebook|twitter|whatsapp|telegram|doubleclick|google|histats|cloudflareinsights|interlinecustomroofingllc|zencdn|wp\.com|tmdb\.org|gravatar|gstatic)/i;

/**
 * Fuentes de la página del player. Se ignoran explícitamente los scripts de
 * anuncios, las imágenes y los MP4 de muestra: el addon solo entrega HLS.
 */
function parsePlayer(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const urls = [];
  const push = (raw) => {
    const u = decodeHtml(String(raw || '')).trim().replace(/\\\//g, '/');
    if (!u) return;
    const abs = absoluteUrl(u, pageUrl || `${base()}/`);
    if (!abs || !/^https?:\/\//i.test(abs) || SKIP_HOST.test(abs)) return;
    urls.push(abs);
  };
  let m;
  const patterns = [
    /<source\b[^>]*\bsrc=["']?([^"'\s>]+)["']?/gi,
    /(?:player\.src|file|src|url)\s*[:=]\s*\(?\s*\{?\s*src\s*:\s*["']([^"']+)["']/gi,
    /(?:player\.src|file|src|url)\s*[:=]\s*["']([^"']+)["']/gi,
    /<iframe\b[^>]*\b(?:data-src|src)=["']?([^"'\s>]+)["']?/gi,
    /\bdata-url=["']?([^"'\s>]+)["']?/gi,
  ];
  for (const re of patterns) {
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1]);
  }
  const uniq = [...new Set(urls)];
  return {
    hls: uniq.filter(isHlsUrl),
    // Un MP4 de muestra no es un embed que haya que resolver.
    embeds: uniq.filter((u) => !isHlsUrl(u) && !/\.mp4(?:\?|$)/i.test(u) && hostOf(u) !== hostOf(base())),
    videos: uniq.filter((u) => /\.mp4(?:\?|$)/i.test(u)),
  };
}

/**
 * @param {string} ref   URL de la ficha devuelta por `searchShows`
 * @param {object} want  { movie, season, episode }
 * @param {object} opts  { probe, fetchPage } (fetchPage es inyectable en tests)
 * @returns {Promise<Array>} HLS (si los hay) + un enlace `external`
 */
async function getStreams(ref, want = {}, opts = {}) {
  const url = playerUrl(ref, want);
  const diag = {
    site: KEY, ref: ref || null, page: url || null, bytes: 0,
    hls: 0, embeds: 0, videos: 0, external: false, reason: null,
  };
  if (!url) {
    diag.reason = 'sin ficha';
    return tagDiag([], diag);
  }
  const cacheKey = `${KEY}:${url}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  const out = [];
  const fetchPage = opts.fetchPage || getPageFallback;
  let body = '';
  try {
    const page = await fetchPage(url, { timeoutMs: 14000, referer: `${base()}/` });
    body = page.body || '';
    diag.bytes = body.length;
    diag.finalUrl = page.url || url;
  } catch (e) {
    diag.pageError = e.message;
    log(KEY, `ficha ${url}:`, e.message);
  }

  const parsed = parsePlayer(body, diag.finalUrl || url);
  diag.embeds = parsed.embeds.length;
  diag.videos = parsed.videos.length;
  const seen = new Set();
  const addHls = (r) => {
    if (!r || !isHlsUrl(r.url)) return;
    const key = String(r.url).toLowerCase().split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      ...r,
      quality: r.quality || qualityFromUrl(r.url),
      audio: r.audio || 'Latino',
      source: SOURCE,
      server: r.server || prettyServer(hostOf(r.url)),
      headers: r.headers || { Referer: `${base()}/` },
    });
  };
  parsed.hls.forEach((u) => addHls({ url: u }));
  if (parsed.embeds.length) {
    const servers = parsed.embeds.slice(0, 6).map((u) => ({
      url: u, server: prettyServer(hostOf(u)), referer: `${base()}/`,
    }));
    const list = await resolveEmbedList(servers, {
      referer: diag.finalUrl || url,
      concurrency: 3,
      budgetMs: 16000,
      probe: !!opts.probe,
    }).catch(() => []);
    if (opts.probe && list.diag) diag.resolve = list.diag;
    list.forEach(addHls);
  }
  diag.hls = out.length;

  // Hoy es el único resultado real: abrir la ficha en el navegador.
  if (externalEnabled()) {
    out.push({
      kind: 'external',
      externalUrl: url,
      source: SOURCE,
      server: SOURCE,
      quality: 'Auto',
      audio: 'Latino',
      note: 'FreePelis requiere cuenta gratuita; su reproductor solo muestra un MP4 de muestra y no publica HLS.',
    });
    diag.external = true;
  }
  diag.note = diag.hls
    ? 'HLS público encontrado en la ficha'
    : 'sin .m3u8 público (el sitio sirve MP4 de muestra con muro de registro)';
  tagDiag(out, diag);
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  KEY,
  base,
  externalEnabled,
  cleanTitle,
  parseSearch,
  searchShows,
  playerUrl,
  detailUrl,
  parsePlayer,
  getStreams,
  streamCache,
  SKIP_HOST,
};
