'use strict';

/**
 * MundoDonghua (https://www.mundodonghua.com) — donghua / animación china.
 *
 * Estructura verificada en vivo (HTML real, 2026-11-02):
 *
 *   buscador    /busquedas/<título con +>      -> enlaces /donghua/<slug>
 *   ficha       /donghua/<slug>                -> enlaces /ver/<slug>/<N>
 *   reproductor /ver/<slug>/<N>                -> SIN iframes en el HTML:
 *                                              5 bloques Dean Edwards que,
 *                                              al desempacarse, insertan
 *                                              <iframe src="https://voe.sx/…">,
 *                                              vidhidepro, embedwish, strp2p…
 *
 * Algunos episodios usan además `/api_donghua.php?slug=<token>` (JSON con
 * `source[0].file` o un id de Dailymotion en base64). Solo se aprovechan las
 * URLs de vídeo directas; los ids de Dailymotion no son un `url` de Stremio y
 * se descartan.
 *
 * No se crean cuentas, no se recorre el catálogo y no se intenta saltar
 * publicidad: solo la búsqueda del título pedido y su ficha pública.
 */

const { getPageFallback } = require('./http');
const { Cache } = require('./cache');
const { decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl, isMediaUrl, log } = require('./util');
const dm = require('./directMedia');

const SOURCE = 'MundoDonghua';
const KEY = 'mdh';
const streamCache = new Cache(10 * 60 * 1000, 200);

function base() {
  return String(process.env.MUNDODONGHUA_BASE || 'https://www.mundodonghua.com').replace(/\/+$/, '');
}

function cleanTitle(raw) {
  return decodeHtml(stripTags(String(raw || '')))
    .replace(/\s+/g, ' ').replace(/Donghua\b/gi, '').trim().slice(0, 120);
}

/** Tarjetas del buscador (`/donghua/<slug>` + imagen + título). */
function parseSearch(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const re = /<a\b[^>]*\bhref=["']?([^"'\s>]*\/donghua\/[^"'\s>]+)["']?[^>]*>([\s\S]{0,1200}?)<\/a>/gi;
  const out = [];
  const seen = new Set();
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const href = m[1].replace(/&amp;/g, '&').split('?')[0].replace(/\/+$/, '');
    const url = absoluteUrl(href, pageUrl || `${base()}/`) || '';
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    const inner = m[2];
    const alt = /<img\b[^>]*\balt=["']([^"']*)["']/i.exec(inner);
    const strong = /<(?:strong|b|h5)\b[^>]*>([\s\S]*?)<\/(?:strong|b|h5)>/i.exec(inner);
    let title = cleanTitle((alt && alt[1]) || (strong && strong[1]) || stripTags(inner));
    if (!title) {
      title = (href.split('/').filter(Boolean).pop() || '').replace(/-/g, ' ').trim();
    }
    if (!title) continue;
    const poster = (/<img\b[^>]*\b(?:data-src|src)=["']?([^"'\s>]+)["']?/i.exec(inner) || [])[1] || '';
    const badge = decodeHtml(stripTags(inner));
    seen.add(url);
    out.push({
      title,
      year: null,
      kind: /Película|OVA|Especial/i.test(badge) ? 'movie' : 'series',
      ref: url,
      poster: /^https?:/i.test(poster) ? poster : absoluteUrl(poster, `${base()}/`),
      slug: href.split('/').filter(Boolean).pop() || '',
    });
  }
  return out.slice(0, 30);
}

async function searchShows(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const url = `${base()}/busquedas/${encodeURIComponent(q).replace(/%20/g, '+')}`;
  const fetchPage = opts.fetchPage || getPageFallback;
  const page = await fetchPage(url, {
    timeoutMs: 12000, referer: `${base()}/`, headers: opts.headers || {},
  });
  return parseSearch(page.body, page.url || url);
}

/** URL del reproductor del episodio pedido. */
function episodeUrl(ref, want = {}) {
  const slug = String(ref || '').split('?')[0].split('/').filter(Boolean).pop();
  if (!slug) return '';
  const n = want.movie ? 1 : Math.max(1, Number(want.episode) || 1);
  return `${base()}/ver/${slug}/${n}`;
}

/** Del HTML del player: vídeos directos, iframes y tokens de la API. */
function parsePlayer(html, pageUrl = '') {
  const texts = dm.scanTexts(html);
  const media = dm.collectMedia(texts, pageUrl);
  const embeds = dm.collectEmbedUrls(texts, pageUrl);
  const slugs = [];
  const files = [];
  // El packer puede dejar `"slug":"..."`, `'slug':'...'` o `file:"..."`.
  const slugRe = /(?:\\?["'])slug(?:\\?["'])\s*:\s*(?:\\?["'])([^"'\\]+)/g;
  const fileRe = /(?:\\?["']?)file(?:\\?["']?)\s*:\s*(?:\\?["'])([^"'\\]+)/g;
  for (const text of texts) {
    for (const m of text.matchAll(slugRe)) {
      if (!slugs.includes(m[1])) slugs.push(m[1]);
    }
    for (const m of text.matchAll(fileRe)) {
      const u = dm.normalizeUrl(m[1], pageUrl);
      if (u && isMediaUrl(u) && !files.includes(u)) files.push(u);
    }
  }
  const seen = new Set(media.map((x) => x.url));
  for (const hit of dm.collectMedia([files.join(' ')], pageUrl)) {
    if (!seen.has(hit.url)) media.push(hit);
  }
  return { media, embeds, slugs: slugs.slice(0, 4), texts };
}

/** Extrae URLs reproducibles del JSON de `/api_donghua.php`. */
function parseApi(body, pageUrl = '') {
  let data;
  try { data = JSON.parse(String(body || '')); } catch (_) { return []; }
  if (!data || typeof data !== 'object') return [];
  const urls = [];
  const sources = Array.isArray(data.source) ? data.source : [];
  for (const s of sources) {
    const u = dm.normalizeUrl((s && (s.file || s.url)) || '', pageUrl);
    if (u && isMediaUrl(u)) urls.push(u);
  }
  for (const key of ['file', 'url', 'source']) {
    const u = dm.normalizeUrl(data[key], pageUrl);
    if (u && isMediaUrl(u)) urls.push(u);
  }
  // `data.url` suele ser un id de Dailymotion en base64: NO es un stream.
  return [...new Set(urls)];
}

/**
 * @param {string} ref   URL de /donghua/<slug>
 * @param {object} want  { movie, season, episode }
 * @param {object} opts  { probe, fetchPage }
 */
async function getStreams(ref, want = {}, opts = {}) {
  const url = episodeUrl(ref, want);
  const diag = {
    site: KEY, ref: ref || null, page: url || null, bytes: 0,
    videos: 0, embeds: 0, api: 0, reason: null,
  };
  if (!url) { diag.reason = 'sin ficha'; return dm.tagDiag([], diag); }
  const cacheKey = `${KEY}:${url}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  const fetchPage = opts.fetchPage || getPageFallback;
  let body = '';
  let finalUrl = url;
  try {
    const page = await fetchPage(url, { timeoutMs: 12000, referer: `${base()}/` });
    body = page.body || '';
    finalUrl = page.url || url;
    diag.bytes = body.length;
    diag.finalUrl = finalUrl;
  } catch (e) {
    diag.pageError = e.message;
    log(KEY, `ficha ${url}:`, e.message);
  }

  const parsed = parsePlayer(body, finalUrl);
  const out = [];
  const meta = {
    source: SOURCE, audio: 'Sub Español',
    referer: finalUrl, headers: { Referer: `${base()}/` },
  };
  for (const hit of parsed.media) out.push(dm.mediaResult(hit, meta));

  // Plan B: API propia del sitio, si el packer solo trae `slug`.
  for (const slug of parsed.slugs) {
    const apiUrl = `${base()}/api_donghua.php?slug=${encodeURIComponent(slug)}`;
    try {
      // eslint-disable-next-line no-await-in-loop
      const api = await fetchPage(apiUrl, { timeoutMs: 8000, referer: finalUrl });
      for (const u of parseApi(api.body, api.url || apiUrl)) {
        out.push(dm.mediaResult({ url: u, quality: 'Auto' }, meta));
        diag.api++;
      }
    } catch (e) {
      log(KEY, `api ${slug}:`, e.message);
    }
  }

  diag.embeds = parsed.embeds.length;
  const resolved = await dm.resolveEmbeds(parsed.embeds, meta, {
    budgetMs: Number(opts.budgetMs) || 8000, probe: !!opts.probe,
  });
  out.push(...resolved);
  diag.videos = out.length;
  diag.note = out.length
    ? `${out.filter((r) => isHlsUrl(r.url)).length} HLS · ${out.filter((r) => !isHlsUrl(r.url) && isMediaUrl(r.url)).length} archivos directos`
    : 'sin vídeo directo en el reproductor';
  dm.tagDiag(out, diag);
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE, KEY, base, cleanTitle, parseSearch, searchShows,
  episodeUrl, parsePlayer, parseApi, getStreams, streamCache,
};
