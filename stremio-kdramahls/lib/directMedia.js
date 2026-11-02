'use strict';

/**
 * Extractor compartido de **HLS** (`.m3u8`) y **archivos directos**
 * (`.mp4`, `.m4v`, `.mkv`, `.webm`, `.mov`) para las tres fuentes nuevas
 * (Mundo Donghua `mdh`, PelisPedia `ppd`, AnimeD23 `ad23`) y para el scraper
 * de reproductores embebidos (Vimeus, TukiPlay, VideoAPI, TONPlayer).
 *
 * Los sitios esconden el vídeo de forma distinta (bloques empaquetados de
 * Dean Edwards, `atob`/Base64, `%XX`, concatenaciones, cadenas invertidas,
 * `data-player-url`, `<source>`, `file:"…"`, JSON del reproductor, HLS
 * camuflado `?format=m3u8` o Azure `manifest(format=m3u8-aapl)`…). En vez de
 * un regex por web, aquí se normaliza una sola vez y se escanean TODAS las
 * capas de texto:
 *
 *   HTML/JS -> escapes/percent/ofuscación -> packer -> atob/Base64 -> URLs
 *
 * El módulo NO ejecuta JavaScript ni descarga páginas por su cuenta: solo
 * extrae, normaliza y etiqueta. `extractFromHtml()` puede seguir iframes y
 * resolverlos con `resolvers.js` cuando se le pide (`resolveEmbeds`).
 *
 * Resultado: enlaces que Stremio abre directamente como `url`. Los HLS no
 * llevan `kind` (para que el addon aplique `proxyHeaders`); los archivos
 * directos llevan `kind: 'video'` (player nativo, sin proxy).
 */

const {
  decodeHtml, stripTags, absoluteUrl, hostOf, originOf, isHlsUrl, isHlsLikeUrl,
  isMediaUrl, isAdUrl, mediaExt, qualityFromUrl, qualityRank, prettyServer,
  redactSecrets, log, tagDiag, withTimeout, pMap,
} = require('./util');
const { isSafeUrl } = require('./safeUrl');
const {
  unpackAll, unescapeJs, iframeSrcs, resolveEmbedList, SKIP_MP4_HOSTS,
} = require('./resolvers');
const { extractEmbeds } = require('./embeds');
const { isBlocked } = require('./blocklist');

/** Token de vídeo: absoluto, relativo o dentro de una cadena de JS. */
const MEDIA_TOKEN = /[^\s"'<>()\\,;]*\.(?:m3u8|mp4|m4v|mkv|webm|mov)(?:[?#][^\s"'<>()\\,;]*)?/gi;

/** Analítica, redes sociales, imágenes, CDNs de JS y hosts de DESCARGA. */
const SKIP_HOST = /(google|gstatic|googleapis|googletagmanager|google-analytics|doubleclick|facebook|twitter|telegram|whatsapp|instagram|tiktok|cloudflare|cdn-cgi|histats|disqus|gravatar|wp\.com|w3\.org|schema\.org|youtube|youtu\.be|imgur|image\.tmdb|themoviedb|i0\.wp\.com|jquery|bootstrap|plyr\.io|onesignal|patreon|t\.me|pastea\.me|1fichier|uptobox|mega\.nz|mega\.co\.nz|gofile|fireload|pixeldrain|mediafire|krakenfiles|buzzheavier|workers\.dev|drop\.download|linkvertise|ouo\.io|adf\.ly)/i;

/** Vídeos decorativos del tema (fondo, logo, banner): no son contenido. */
const SKIP_PATH = /\/wp-content\/(?:uploads|themes|plugins)\/.*(?:site|bg|background|logo|banner|pattern)\.(?:webm|mp4|mkv|mov)/i;

/** `atob("…")`, `Base64.decode("…")` y cadenas Base64 sueltas. */
const ATOB_RE = /(?:atob|Base64\.decode|window\.atob)\s*\(\s*["']([A-Za-z0-9+/=\s_-]{16,}?)["']\s*\)/gi;
const B64_RE = /["']([A-Za-z0-9+/=_-]{40,})["']/g;

/** HLS camuflado: `?format=m3u8`, `?type=hls`, `manifest(format=m3u8-aapl)`. */
const HLS_TYPE_URL_RE = /["'`]\s*((?:https?:)?\/\/[^\s"'`<>\\]+?[?&](?:format|type|output|protocol|file|source)=[^\s"'`<>\\]*(?:m3u8|hls)[^\s"'`<>\\]*)\s*["'`]/gi;
const HLS_AZURE_RE = /["'`]\s*((?:https?:)?\/\/[^\s"'`<>\\]*manifest\(format=m3u8[^\s"'`<>\\]*)\s*["'`]/gi;

/** Capas extra que usan los agregadores (Vimeus/VideoAPI/TONPlayer/TukiPlay). */
const PERCENT_RUN_RE = /(?:%[0-9A-Fa-f]{2}|[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=]){8,}/g;
const TAG_URL_RE = /<(?:iframe|frame|script|source|video|embed|object|track)\b[^>]*?\b(?:src|data-src|data-url|data-file|data-source|href)\s*=\s*(["'`])([^"'`]+)\1/gi;
const CONFIG_URL_RE = /["'`]\s*((?:https?:)?\/\/[^\s"'`<>\\]+|\/(?:api|ajax|embed|player|source|stream|hls|config|media|manifest|playlist|file|load|fetch|resolve|prorcp|rcp)[^\s"'`<>\\]*)\s*["'`]/gi;
const LOCATION_RE = /(?:location(?:\.href)?|window\.location)\s*=\s*["'`]([^"'`]+)["'`]/gi;
const META_REFRESH_RE = /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'`\s>]+)/gi;
const STATIC_ASSET_RE = /\.(?:css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|mp3|aac|ts|m4s)(?:[?#]|$)/i;
const API_LIKE_RE = /\.(?:json|php|aspx?|do|txt|xml)(?:$|\?)|\/(?:api|ajax|v\d+|sources?|get_?source|get_?link|config|load|fetch|resolve|prorcp|rcp)(?:\/|$|\?)/i;

function blocked(url) {
  const host = hostOf(url);
  if (!host) return true;
  if (SKIP_HOST.test(host) || SKIP_PATH.test(url) || isAdUrl(url)) return true;
  if (SKIP_MP4_HOSTS.test(host) || isBlocked(host)) return true;
  return false;
}

/**
 * Decodifica entidades HTML, escapes JS (`\/`, `\uXXXX`, `\xXX`) y comillas
 * sueltas; resuelve URLs relativas/protocol-relative contra `base`.
 * Devuelve '' si no es una URL HTTP pública de vídeo.
 */
function normalizeUrl(raw, base = '') {
  let v = decodePercentText(unescapeJs(decodeHtml(String(raw || ''))))
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/gi, '&')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/[,;\\]+$/g, '');
  // Un `)` final suele ser puntuación del JS, PERO `manifest(format=m3u8-aapl)`
  // lo necesita: no se recorta en ese caso.
  if (v.endsWith(')') && !/\(format=m3u8/i.test(v)) v = v.slice(0, -1);
  if (!v || /^(javascript|data|blob|mailto|tel):/i.test(v)) return '';
  if (v.startsWith('//')) v = `https:${v}`;
  else if (!/^https?:\/\//i.test(v)) v = absoluteUrl(v, base) || '';
  if (!/^https?:\/\//i.test(v)) return '';
  if (blocked(v)) return '';
  return v;
}

/** Busca "720p"/"1080p"/"4K" cerca de la URL (etiquetas del reproductor). */
function nearbyQuality(text, at) {
  // Quita las URLs del contexto: un `/720p/video.mp4` vecino no es la etiqueta
  // de calidad del manifiesto HLS que estamos mirando.
  const around = String(text || '')
    .slice(Math.max(0, at - 220), at + 220)
    .replace(/https?:\/\/[^\s"'<>]+/gi, ' ')
    .replace(/[^\s"'<>,;]*\.(?:m3u8|mp4|m4v|mkv|webm|mov)\S*/gi, ' ');
  const m = /(2160p|1080p|720p|480p|360p|240p|4k)/i.exec(around);
  if (!m) return '';
  return /^4k$/i.test(m[1]) ? '4K' : m[1].toLowerCase();
}

/** Decodifica Base64 (estándar y URL-safe) sin lanzar excepciones. */
function decodeBase64(s) {
  try {
    const clean = String(s || '').replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (clean.length < 16 || clean.length > 200000) return '';
    const pad = clean + '='.repeat((4 - (clean.length % 4)) % 4);
    const text = Buffer.from(pad, 'base64').toString('utf8');
    // Solo nos interesan capas que realmente escondan una URL de vídeo.
    return /\.(?:m3u8|mp4|m4v|mkv|webm|mov)\b|https?:\/\//i.test(text) ? text : '';
  } catch (_) {
    return '';
  }
}

/** Decodifica corridas `%XX` (URLs escritas como `https%3A%2F%2F…`). */
function decodePercentText(s) {
  return String(s || '').replace(PERCENT_RUN_RE, (run) => {
    if (!/%[0-9A-Fa-f]{2}/.test(run)) return run;
    try { return decodeURIComponent(run); } catch (_) { return run; }
  });
}

/** Invierte cadenas con `.m3u8` al revés (`8u3m.`), ofuscación habitual. */
function reverseObfuscated(s) {
  const text = String(s || '');
  if (!/8u3m\./i.test(text)) return text;
  return text.replace(/["'`]([^"'`]{6,})["'`]/g, (m, body) => (
    /8u3m\./i.test(body) ? m[0] + [...body].reverse().join('') + m[0] : m
  ));
}

/** Une concatenaciones JS `"https://x/" + "master.m3u8" + "?t=1"`. */
function flattenConcat(s) {
  let out = String(s || '');
  for (let pass = 0; pass < 3; pass += 1) {
    const next = out.replace(
      /(["'`])([^"'`]{4,})\1\s*\+\s*(["'`])([^"'`]{1,})\3/g,
      (_m, q1, a, _q2, b) => `${q1}${a}${b}${q1}`
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Devuelve todas las capas de texto a escanear, SIN ejecutar JavaScript:
 * entidades/escapes, `%XX`, concatenaciones, cadenas invertidas, packer de
 * Dean Edwards y Base64/atob (con una segunda pasada sobre lo decodificado).
 */
function scanTexts(html) {
  const raw = String(html || '');
  const clean = unescapeJs(decodeHtml(raw));
  const layers = [clean];
  const add = (t) => {
    const v = t ? unescapeJs(decodeHtml(String(t))) : '';
    if (v && !layers.includes(v) && layers.length < 14) layers.push(v);
  };

  add(decodePercentText(clean));
  add(flattenConcat(clean));
  add(reverseObfuscated(clean));

  // Packer sobre el original y sobre la versión percent-decodificada.
  for (const block of unpackAll(`${clean}\n${layers[1] || ''}`)) add(block);

  // Base64/atob sobre todas las capas anteriores; luego una 2ª pasada.
  const b64Inputs = layers.slice();
  for (const text of b64Inputs) {
    const candidates = [];
    let m;
    ATOB_RE.lastIndex = 0;
    // eslint-disable-next-line no-cond-assign
    while ((m = ATOB_RE.exec(text)) !== null) candidates.push(m[1]);
    B64_RE.lastIndex = 0;
    // eslint-disable-next-line no-cond-assign
    while ((m = B64_RE.exec(text)) !== null && candidates.length < 10) candidates.push(m[1]);
    for (const c of candidates) {
      const dec = decodeBase64(c);
      if (dec) add(dec);
    }
  }
  const second = layers.slice();
  for (const text of second) {
    add(decodePercentText(text));
    add(flattenConcat(text));
    add(reverseObfuscated(text));
  }
  return layers;
}

/**
 * Extrae URLs reproducibles (HLS + archivos directos) de HTML/JS.
 *
 * @param {string|string[]} texts  HTML o capas ya desempaquetadas
 * @param {string} base            URL de la página para resolver relativas
 * @param {object} opts            { formats, limit, skipSameHost, skipHost }
 * @returns {Array<{url,quality,ext,format}>}
 */
function collectMedia(texts, base = '', opts = {}) {
  const {
    formats = ['hls', 'video'],
    limit = 20,
    skipSameHost = false,
    skipHost = null,
  } = opts;
  const pageHost = hostOf(base);
  const map = new Map();

  const push = (raw, src, at, forcedHls = false) => {
    const token = String(raw || '').trim();
    // Un nombre suelto (`"master.m3u8"`) suele ser el fragmento de una
    // concatenación JS; la capa `flattenConcat` ya entrega la URL completa.
    // Resolverlo contra la página produce falsos positivos.
    if (!/^(?:https?:)?\/\//i.test(token)
      && !/^[/.\/]/.test(token)
      && !token.includes('/')
      && !token.includes('?')) return;
    const url = normalizeUrl(token, base);
    if (!url || !isMediaUrl(url)) return;
    if (skipSameHost && pageHost && hostOf(url) === pageHost) return;
    if (skipHost && skipHost.test(url)) return;
    const hls = forcedHls || isHlsUrl(url) || isHlsLikeUrl(url);
    if ((hls && !formats.includes('hls')) || (!hls && !formats.includes('video'))) return;
    const fromUrl = qualityFromUrl(url);
    const quality = fromUrl !== 'Auto' ? fromUrl : (nearbyQuality(src, at) || 'Auto');
    const hit = {
      url,
      quality,
      ext: mediaExt(url) || (hls ? 'm3u8' : 'mp4'),
      format: hls ? 'hls' : 'video',
    };
    const prev = map.get(url);
    if (!prev || qualityRank(quality) > qualityRank(prev.quality)) map.set(url, hit);
  };

  for (const text of (Array.isArray(texts) ? texts : [texts])) {
    const src = String(text || '');
    for (const re of [MEDIA_TOKEN, HLS_TYPE_URL_RE, HLS_AZURE_RE]) {
      re.lastIndex = 0;
      let m;
      // eslint-disable-next-line no-cond-assign
      while ((m = re.exec(src)) !== null) {
        push(re === MEDIA_TOKEN ? m[0] : m[1], src, m.index, re !== MEDIA_TOKEN);
        if (re.lastIndex === m.index) re.lastIndex += 1;
      }
    }
  }
  return [...map.values()]
    .sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality)
      || (a.format === 'hls' ? -1 : 1) - (b.format === 'hls' ? -1 : 1))
    .slice(0, Math.max(1, limit));
}

/**
 * Iframes, `data-player-url` y enlaces a reproductores conocidos que NO son
 * ya un archivo de vídeo. Se resuelven aparte con `resolveEmbeds()`.
 */
function collectEmbedUrls(texts, base = '') {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const u = normalizeUrl(raw, base);
    if (!u || seen.has(u) || isMediaUrl(u)) return;
    if (blocked(u)) return;
    seen.add(u);
    out.push(u);
  };
  for (const text of (Array.isArray(texts) ? texts : [texts])) {
    const src = String(text || '');
    for (const u of iframeSrcs(src, base)) push(u);
    for (const e of extractEmbeds(src, base)) push(e.url);
    let m;
    const dataRe = /\bdata-(?:player-url|player|embed|url|video)\s*=\s*["']([^"']+)["']/gi;
    // eslint-disable-next-line no-cond-assign
    while ((m = dataRe.exec(src)) !== null) push(m[1]);
  }
  return out.slice(0, 10);
}

/**
 * Descubre páginas de configuración/API/iframe que un reproductor pide por JS.
 * Es la parte «deep scan» del scraper: el `.m3u8` rara vez está en el primer
 * HTML de un agregador (Vimeus, TukiPlay, VideoAPI, TONPlayer).
 *
 * No sigue imágenes, CSS, fuentes ni segmentos; exige indicios en la ruta,
 * contexto de iframe/script/fetch o redirección. Devuelve URLs absolutas,
 * deduplicadas y ordenadas por confianza.
 */
function findConfigUrls(html, baseUrl = '', opts = {}) {
  const max = Math.max(1, Number(opts.max) || 6);
  const texts = scanTexts(html);
  const candidates = new Map();
  let order = 0;

  const add = (raw, context = '', bonus = 0) => {
    const abs = absoluteUrl(raw, baseUrl);
    if (!abs || !isSafeUrl(abs)) return;
    if (isMediaUrl(abs)) return; // es el vídeo, no una página de configuración
    if (STATIC_ASSET_RE.test(abs)) return;
    let u;
    try { u = new URL(abs); } catch (_) { return; }
    const path = u.pathname.replace(/\/+$/, '') || '/';
    const pathAndQuery = `${path}${u.search}`.toLowerCase();
    const ctx = String(context).toLowerCase();
    const hints = /(?:^|\/)(?:api|ajax|embed|player|watch|video|source|stream|hls|config|media|manifest|playlist|file|load|fetch|resolve|prorcp|rcp)(?:\/|$|[._?-])/i.test(pathAndQuery);
    const endpoint = /\.(?:json|php|aspx?|do|txt|xml)(?:$|\?)/i.test(pathAndQuery);
    const iframe = /<(?:iframe|frame)\b/.test(ctx);
    const mediaTag = /<(?:source|video|embed|object)\b/.test(ctx);
    const redirect = /@redirect|http-equiv|\blocation\b/.test(ctx);
    const request = /\b(?:fetch|xmlhttprequest|axios|\.get\s*\(|\.post\s*\()/.test(ctx);
    const script = /<script\b/.test(ctx) && /\.js(?:\?|$)/i.test(pathAndQuery);
    if (path === '/' && !hints && !endpoint && !redirect) return;
    if (!hints && !endpoint && !iframe && !mediaTag && !redirect && !request && !script) return;
    let score = 0;
    if (hints) score += 35;
    if (endpoint) score += 25;
    if (iframe) score += 30;
    if (mediaTag) score += 20;
    if (redirect) score += 40;
    if (request) score += 25;
    if (script) score += 10;
    if (API_LIKE_RE.test(pathAndQuery)) score += 15;
    try { if (new URL(baseUrl).hostname === u.hostname) score += 5; } catch (_) { /* noop */ }
    const key = u.href;
    const prev = candidates.get(key);
    if (!prev || score + bonus > prev.score) candidates.set(key, { score: score + bonus, order: order++ });
  };

  for (const src of texts) {
    let m;
    META_REFRESH_RE.lastIndex = 0;
    // eslint-disable-next-line no-cond-assign
    while ((m = META_REFRESH_RE.exec(src)) !== null) add(m[1], `@redirect ${m[0]}`);
    LOCATION_RE.lastIndex = 0;
    // eslint-disable-next-line no-cond-assign
    while ((m = LOCATION_RE.exec(src)) !== null) add(m[1], `@redirect ${m[0]}`);
    TAG_URL_RE.lastIndex = 0;
    // eslint-disable-next-line no-cond-assign
    while ((m = TAG_URL_RE.exec(src)) !== null) add(m[2], m[0]);
    CONFIG_URL_RE.lastIndex = 0;
    // eslint-disable-next-line no-cond-assign
    while ((m = CONFIG_URL_RE.exec(src)) !== null) {
      add(m[1], src.slice(Math.max(0, m.index - 120), Math.min(src.length, CONFIG_URL_RE.lastIndex + 120)));
      if (CONFIG_URL_RE.lastIndex === m.index) CONFIG_URL_RE.lastIndex += 1;
    }
  }
  return [...candidates.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[1].order - b[1].order)
    .slice(0, max)
    .map(([url]) => url);
}

/** Convierte un hallazgo en un resultado del pipeline/addon. */
function mediaResult(hit, meta = {}) {
  const hls = hit.format === 'hls' || isHlsUrl(hit.url);
  const referer = meta.referer || originOf(hit.url) || '';
  return {
    ...(hls ? {} : { kind: 'video' }),
    format: hls ? 'hls' : 'video',
    ext: hit.ext || mediaExt(hit.url) || 'm3u8',
    url: hit.url,
    quality: hit.quality || meta.quality || 'Auto',
    audio: meta.audio || 'Sub Español',
    source: meta.source || '',
    server: meta.server || prettyServer(hostOf(hit.url)),
    headers: meta.headers || { Referer: referer },
  };
}

/** Dedupe por URL conservando la mejor calidad. */
function dedupeMedia(list) {
  const map = new Map();
  for (const r of list || []) {
    if (!r || !isSafeUrl(r.url) || (!isMediaUrl(r.url) && !['hls', 'video'].includes(r.format))) continue;
    const key = String(r.url).split('#')[0];
    const prev = map.get(key);
    if (!prev || qualityRank(r.quality) > qualityRank(prev.quality)) {
      map.set(key, { ...r, format: r.format || (isHlsUrl(r.url) ? 'hls' : 'video') });
    }
  }
  return [...map.values()].sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality)
    || ((a.format === 'video' ? 1 : 0) - (b.format === 'video' ? 1 : 0)));
}

/**
 * Resuelve iframes con el resolver general. Acepta tanto el `.m3u8` que
 * devuelve como un archivo directo si algún resolver lo publica.
 */
async function resolveEmbeds(urls, meta = {}, opts = {}) {
  const items = (urls || []).slice(0, 6).map((e) => (typeof e === 'string' ? { url: e } : e)).filter((e) => e && e.url);
  if (!items.length) return [];
  const audios = new Map(items.map((e) => [e.url, e.audio || '']));
  try {
    const resolved = await resolveEmbedList(
      items.map((e) => ({
        url: e.url,
        server: e.server || prettyServer(hostOf(e.url)),
        referer: e.referer || meta.referer || '',
        audio: e.audio || meta.audio || '',
      })),
      {
        referer: meta.referer || '',
        concurrency: 3,
        budgetMs: Number(opts.budgetMs) || 8000,
        verify: !!opts.verify,
        probe: !!opts.probe,
      }
    );
    return dedupeMedia((Array.isArray(resolved) ? resolved : [])
      .filter((r) => r && isMediaUrl(r.url))
      .map((r) => mediaResult({
        url: r.url,
        quality: r.quality || qualityFromUrl(r.url),
        ext: mediaExt(r.url),
      }, {
        ...meta,
        audio: r.audio || audios.get(items.find((e) => r.url.includes(hostOf(e.url)))?.url) || meta.audio,
        server: r.server || prettyServer(hostOf(r.url)),
        headers: r.headers || { Referer: meta.referer || '' },
      })));
  } catch (e) {
    log('directMedia', 'embeds:', e.message);
    return [];
  }
}

/**
 *Extractor de una página completa: HLS + MP4 en el HTML/JS, más (opcional)
 * resolución de iframes y escaneo profundo de las páginas de esos iframes.
 *
 * No lanza excepciones de red: los fallos se anotan en `.diag`.
 *
 * @param {string} html
 * @param {object} opts { pageUrl, meta, resolveEmbeds, deep, fetchPage, formats }
 * @returns {Promise<Array>} streams con `.diag`
 */
async function extractFromHtml(html, opts = {}) {
  const pageUrl = opts.pageUrl || opts.base || '';
  const meta = opts.meta || {};
  const texts = scanTexts(html);
  const found = collectMedia(texts, pageUrl, { formats: opts.formats, limit: opts.limit });
  const out = found.map((hit) => mediaResult(hit, { ...meta, referer: meta.referer || pageUrl }));
  const embeds = collectEmbedUrls(texts, pageUrl);
  const diag = {
    page: pageUrl || null,
    bytes: String(html || '').length,
    layers: texts.length,
    media: out.length,
    embeds: embeds.length,
    resolved: 0,
    deepPages: 0,
    errors: [],
  };

  // 1) Resolver general (HLS de Filemoon/StreamWish/Byse/fastream…).
  if (opts.resolveEmbeds !== false && embeds.length) {
    const resolved = await resolveEmbeds(embeds, { ...meta, referer: meta.referer || pageUrl }, opts);
    out.push(...resolved);
    diag.resolved = resolved.length;
  }

  // 2) Escaneo profundo: abrir hasta 4 páginas de reproductor y leer su HTML.
  //    Aquí aparecen los MP4 que el resolver HLS descarta (PelisPedia /
  //    trembed -> fastream, contenedores de AnimeD23, espejos de Mundo Donghua).
  const deepTargets = opts.deep
    ? [...new Set([...embeds, ...findConfigUrls(html, pageUrl, { max: 4 })])].slice(0, 4)
    : [];
  if (opts.deep && typeof opts.fetchPage === 'function' && deepTargets.length) {
    const pages = await pMap(deepTargets, async (url) => {
      try {
        const p = await withTimeout(
          opts.fetchPage(url, { timeoutMs: 10000, referer: pageUrl || meta.referer || '' }),
          11000,
          'player'
        );
        return p && p.body ? { url: p.url || url, body: p.body } : null;
      } catch (e) {
        diag.errors.push(`${hostOf(url)}: ${redactSecrets(e.message)}`);
        return null;
      }
    }, 2);
    for (const p of pages) {
      if (!p) continue;
      diag.deepPages += 1;
      const inner = collectMedia(scanTexts(p.body), p.url, { formats: opts.formats, limit: opts.limit });
      out.push(...inner.map((hit) => mediaResult(hit, { ...meta, referer: p.url })));
    }
  }

  const results = dedupeMedia(out);
  diag.hls = results.filter((r) => r.format === 'hls').length;
  diag.video = results.filter((r) => r.format === 'video').length;
  if (!results.length) diag.reason = 'sin HLS ni archivos directos en la página';
  return tagDiag(results, diag);
}

module.exports = {
  MEDIA_TOKEN,
  SKIP_HOST,
  SKIP_PATH,
  normalizeUrl,
  nearbyQuality,
  scanTexts,
  decodePercentText,
  reverseObfuscated,
  flattenConcat,
  findConfigUrls,
  collectMedia,
  collectEmbedUrls,
  mediaResult,
  dedupeMedia,
  resolveEmbeds,
  extractFromHtml,
  tagDiag,
  stripTags,
};
