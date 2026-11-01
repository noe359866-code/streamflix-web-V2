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
 * La página del reproductor NO publica HLS: trae `<source>` con MP4
 * (`streamx.me/...` o `/videos/netflix.mp4`), un script de anuncios y un muro
 * de registro que pausa el vídeo a los 4-10 s (`#mdlregister`). No hay
 * `data-url`, ni iframes de servidores, ni `.m3u8`.
 *
 * Stremio reproduce sin problema un `url` MP4, así que el proveedor:
 *   1) Emite esos MP4 como `kind: 'video'` (enlace directo reproducible), con
 *      la calidad del `label` de cada `<source>` y dedupe por URL.
 *   2) Parsea también `player.src`, iframes y `data-url`, y resuelve embeds con
 *      `resolveEmbedList`: si el sitio publica `.m3u8` algún día, funcionará
 *      sin tocar el pipeline.
 *   3) Añade un resultado `kind: 'external'` con `externalUrl` a la ficha,
 *      como respaldo para abrir el reproductor original en el navegador.
 *      Se puede desactivar con `FREEPELIS_EXTERNAL=0`.
 *
 * Aviso honesto: los MP4 que sirve hoy el sitio parecen clips de muestra
 * (nombres `m3tr0g0ldw1n.mp4` / `netflix.mp4`) y su web interrumpe la
 * reproducción con el modal de registro. El addon entrega la URL tal cual la
 * publica; no la modifica, no crea cuentas ni intenta saltar ese muro, y no
 * recorre el catálogo (solo la búsqueda del título pedido).
 */

const { getPageFallback } = require('./http');
const { resolveEmbedList } = require('./resolvers');
const { Cache } = require('./cache');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl,
  qualityFromUrl, qualityRank, prettyServer, log, tagDiag,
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

/** Los MP4 directos se pueden apagar (por ejemplo, si el host bloquea el player). */
function mp4Enabled() {
  return !/^(0|false|no|off)$/i.test(String(process.env.FREEPELIS_MP4 ?? '1'));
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
 * Fuentes de la página del player. Se ignoran los scripts de anuncios y las
 * imágenes; los MP4 se devuelven como objetos `{ url, quality }` porque son
 * enlaces directos reproducibles en Stremio.
 */
function parsePlayer(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const absUrl = (raw) => {
    const u = decodeHtml(String(raw || '')).trim().replace(/\\\//g, '/');
    if (!u) return '';
    const abs = absoluteUrl(u, pageUrl || `${base()}/`);
    return abs && /^https?:\/\//i.test(abs) && !SKIP_HOST.test(abs) ? abs : '';
  };
  const urls = [];
  const push = (raw) => { const u = absUrl(raw); if (u) urls.push(u); };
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

  // Los tres <source> suelen apuntar al MISMO MP4 con etiquetas 480p/720p/
  // 1080p: se deduplica por URL y se conserva la mejor calidad declarada.
  const videoMap = new Map();
  const addVideo = (u, label) => {
    if (!u || !/\.mp4(?:\?|$)/i.test(u)) return;
    const quality = /^\d{3,4}p$/i.test(String(label || '')) ? String(label).toLowerCase() : 'Auto';
    const prev = videoMap.get(u);
    if (!prev || qualityRank(quality) > qualityRank(prev.quality)) {
      videoMap.set(u, { url: u, quality });
    }
  };
  for (const tag of s.matchAll(/<source\b([^>]*)>/gi)) {
    const src = (/\bsrc=["']?([^"'\s>]+)["']?/i.exec(tag[1]) || [])[1];
    const label = (/\blabel=["']?([^"'\s>]+)["']?/i.exec(tag[1]) || [])[1];
    addVideo(absUrl(src), label);
  }
  for (const j of s.matchAll(/\bsrc\s*:\s*["']([^"']+\.mp4[^"']*)["']/gi)) {
    addVideo(absUrl(j[1]), 'Auto');
  }

  const uniq = [...new Set(urls)];
  return {
    hls: uniq.filter(isHlsUrl),
    // Un MP4 no es un embed que haya que resolver.
    embeds: uniq.filter((u) => !isHlsUrl(u) && !/\.mp4(?:\?|$)/i.test(u) && hostOf(u) !== hostOf(base())),
    videos: [...videoMap.values()],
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

  // MP4 directo: Stremio lo reproduce con su reproductor nativo. Se marca
  // `kind: 'video'` para que el pipeline NO lo descarte (solo esta fuente
  // puede emitir MP4; el resto del addon sigue siendo HLS).
  if (mp4Enabled()) {
    for (const v of parsed.videos) {
      out.push({
        kind: 'video',
        url: v.url,
        quality: v.quality,
        audio: 'Latino',
        source: SOURCE,
        server: SOURCE,
        headers: { Referer: `${base()}/` },
      });
    }
  }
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
  diag.hls = out.filter((r) => !r.kind && isHlsUrl(r.url)).length;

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
    : (diag.videos
      ? 'sin .m3u8 público; se emiten los MP4 directos de la ficha'
      : 'sin .m3u8 ni MP4 en la ficha');
  tagDiag(out, diag);
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  KEY,
  base,
  externalEnabled,
  mp4Enabled,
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
