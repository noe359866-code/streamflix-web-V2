'use strict';

/**
 * Helpers compartidos por las fuentes nuevas (MundoDonghua, Pelispedia,
 * AnimeD23) y, en general, por cualquier fuente que publique un archivo de
 * vídeo directo.
 *
 * Stremio reproduce como `url` cualquier HLS, MP4, MKV, WebM, AVI, MOV…,
 * así que ya no hace falta una excepción por fuente para los MP4: se acepta
 * todo lo que `isMediaUrl()` reconozca. Este módulo solo extrae, normaliza y
 * etiqueta esas URLs (y los iframes que haya que resolver aparte).
 */

const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl, isMediaUrl,
  mediaExt, qualityFromUrl, qualityRank, prettyServer, log, tagDiag,
} = require('./util');
const { unpackAll, iframeSrcs, resolveEmbedList } = require('./resolvers');

const MEDIA_TOKEN = /[^\s"'<>()\\,;]*\.(?:m3u8|mp4|m4v|mkv|webm|avi|mov|mpg|mpeg|wmv|flv|3gp|ogv|m2ts)(?:[?#][^\s"'<>()\\,;]*)?/gi;

/** Dominios que nunca son vídeo: analítica, imágenes, CDNs de JS, redes… */
const SKIP_HOST = /google|gstatic|googleapis|googletagmanager|doubleclick|facebook|twitter|cloudflareinsights|histats|gravatar|wp\.com|w3\.org|schema\.org|youtube|youtu\.be|imgur|tmdb\.org|image\.tmdb|i0\.wp\.com|media\.kitsu|jquery|bootstrap|plyr\.io|onesignal|patreon|t\.me/i;
/** Vídeos decorativos del theme (fondos, logos) que no son contenido. */
const SKIP_PATH = /\/wp-content\/(?:uploads|themes|plugins)\/.*(?:site|bg|background|logo|banner|pattern)\.(?:webm|mp4|mkv)/i;

/** Decodifica entidades, escapados JS y comillas sueltas; resuelve relativas. */
function normalizeUrl(raw, base = '') {
  let v = decodeHtml(String(raw || ''))
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/gi, '&')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/[),;\\]+$/g, '');
  if (!v || /^(javascript|data|blob|mailto|tel):/i.test(v)) return '';
  if (v.startsWith('//')) v = `https:${v}`;
  else if (!/^https?:\/\//i.test(v)) v = absoluteUrl(v, base) || '';
  if (!/^https?:\/\//i.test(v)) return '';
  if (SKIP_HOST.test(hostOf(v)) || SKIP_HOST.test(v)) return '';
  return v;
}

/** Busca "720p"/"1080p"/"4K" cerca de la URL (etiquetas del botón del player). */
function nearbyQuality(text, at) {
  const around = String(text || '').slice(Math.max(0, at - 220), at + 220);
  const m = /(2160p|1080p|720p|480p|360p|4k)/i.exec(around);
  if (!m) return '';
  return m[1].toLowerCase() === '4k' ? '4K' : m[1].toLowerCase();
}

/**
 * Extrae URLs de vídeo directo de uno o varios textos (HTML o JS desempacado).
 * @returns {Array<{url:string, quality:string, ext:string}>}
 */
function collectMedia(texts, base = '') {
  const map = new Map();
  for (const text of (Array.isArray(texts) ? texts : [texts])) {
    const src = String(text || '');
    for (const m of src.matchAll(MEDIA_TOKEN)) {
      const url = normalizeUrl(m[0], base);
      if (!url || !isMediaUrl(url) || SKIP_PATH.test(url)) continue;
      const fromUrl = qualityFromUrl(url);
      const quality = fromUrl !== 'Auto' ? fromUrl : (nearbyQuality(src, m.index) || 'Auto');
      const prev = map.get(url);
      if (!prev || qualityRank(quality) > qualityRank(prev.quality)) {
        map.set(url, { url, quality, ext: mediaExt(url) || (isHlsUrl(url) ? 'm3u8' : 'mp4') });
      }
    }
  }
  return [...map.values()].sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
}

/** Iframes y `data-player-url` (sin contar los archivos directos, ya recogidos). */
function collectEmbedUrls(texts, base = '') {
  const out = [];
  for (const text of (Array.isArray(texts) ? texts : [texts])) {
    const src = String(text || '');
    for (const u of iframeSrcs(src, base)) out.push(u);
    for (const m of src.matchAll(/\bdata-player-url\s*=\s*["']([^"']+)["']/gi)) {
      const u = normalizeUrl(m[1], base);
      if (u) out.push(u);
    }
  }
  return [...new Set(out)].filter((u) => !isMediaUrl(u) && !SKIP_HOST.test(hostOf(u))).slice(0, 10);
}

/** Desempaca bloques Dean Edwards y devuelve HTML + JS para escanear. */
function scanTexts(html) {
  return [String(html || ''), ...unpackAll(html)];
}

/** Convierte una URL directa en resultado del pipeline. */
function mediaResult(hit, meta = {}) {
  const hls = isHlsUrl(hit.url);
  return {
    ...(hls ? {} : { kind: 'video' }),
    url: hit.url,
    quality: hit.quality || meta.quality || 'Auto',
    audio: meta.audio || 'Sub Español',
    source: meta.source || '',
    server: meta.server || prettyServer(hostOf(hit.url)),
    headers: meta.headers || { Referer: meta.referer || '' },
  };
}

/** Resuelve iframes con el resolver general (solo acepta URLs reproducibles). */
async function resolveEmbeds(urls, meta = {}, opts = {}) {
  const list = (urls || []).slice(0, 6).map((url) => ({
    url,
    server: prettyServer(hostOf(url)),
    referer: meta.referer || '',
  }));
  if (!list.length) return [];
  try {
    const resolved = await resolveEmbedList(list, {
      referer: meta.referer || '',
      concurrency: 3,
      budgetMs: Number(opts.budgetMs) || 6000,
      probe: !!opts.probe,
      verify: false,
    });
    return (Array.isArray(resolved) ? resolved : [])
      .filter((r) => r && (isHlsUrl(r.url) || isMediaUrl(r.url)))
      .map((r) => mediaResult({
        url: r.url,
        quality: r.quality || qualityFromUrl(r.url),
        ext: mediaExt(r.url),
      }, {
        ...meta,
        server: r.server || prettyServer(hostOf(r.url)),
        headers: r.headers || { Referer: meta.referer || '' },
      }));
  } catch (e) {
    log('directMedia', 'embeds:', e.message);
    return [];
  }
}

module.exports = {
  MEDIA_TOKEN, SKIP_HOST, SKIP_PATH,
  normalizeUrl, nearbyQuality, collectMedia, collectEmbedUrls,
  scanTexts, mediaResult, resolveEmbeds, tagDiag, stripTags,
};
