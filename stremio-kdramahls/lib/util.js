'use strict';

/**
 * Utilidades compartidas: texto/HTML, URLs, filtro HLS, calidad, concurrencia.
 */

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

const NAMED_ENTITIES = {
  nbsp: ' ', iexcl: '¡', iquest: '¿', laquo: '«', raquo: '»',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü',
  agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û',
  auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö',
  aelig: 'æ', oslash: 'ø', aring: 'å', ccedil: 'ç',
  copy: '©', reg: '®', deg: '°', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', amp: '&',
};

function decodeHtml(s) {
  return String(s || '')
    .replace(/&([a-zA-Z]+);/g, (m, name) => (NAMED_ENTITIES[name] !== undefined ? NAMED_ENTITIES[name] : m))
    .replace(/&amp;/gi, '&')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&quot;|&#34;|&#x22;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const c = Number(n);
      return Number.isFinite(c) && c > 0 && c < 0x10ffff ? String.fromCodePoint(c) : '';
    })
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/');
}

function stripTags(s) {
  return decodeHtml(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Resuelve href (absoluta, //, relativa) contra base. Devuelve null si inválida. */
function absoluteUrl(href, base) {
  if (!href) return null;
  let v = decodeHtml(String(href)).trim().replace(/\\\//g, '/');
  if (!v || /[\s<>"'`]/.test(v) || /\$\{/.test(v)) return null;
  if (/^(javascript|data|blob|mailto|tel):/i.test(v)) return null;
  try {
    if (v.startsWith('//')) {
      const proto = /^https:/i.test(String(base || '')) ? 'https:' : 'https:';
      v = proto + v;
    }
    const u = new URL(v, base || undefined);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.href;
  } catch (_) {
    return null;
  }
}

function hostOf(u) {
  try { return new URL(u).hostname.toLowerCase(); } catch (_) { return ''; }
}

function originOf(u) {
  try { return new URL(u).origin; } catch (_) { return ''; }
}

/**
 * ¿Es un anuncio/analítica? Los iframes de publicidad aparecen mezclados con
 * los reproductores (`ads.example.com/banner`), así que se descartan por host
 * y por ruta antes de intentar resolverlos.
 */
const AD_HOST = /(^|\.)(ads?|adserv\w*|banners?|popads|propellerads|adservice|adnxs|outbrain|taboola|mgid|revcontent)\./i;
const AD_PATH = /\/(?:ads?|banners?|publicidad|anuncios)(?:\/|[?#]|$)/i;

function isAdUrl(u) {
  const s = String(u || '');
  if (!s) return false;
  const h = hostOf(s);
  if (h && AD_HOST.test(h)) return true;
  try {
    const { pathname, search } = new URL(s);
    return AD_PATH.test(pathname) || /(?:^|[?&])ad(?:s|unit|slot)=/i.test(search);
  } catch (_) {
    return false;
  }
}

/** Filtro estricto HLS: solo acepta URLs .m3u8 (con o sin query). */
function isHlsUrl(u) {
  if (!u || typeof u !== 'string') return false;
  const v = u.trim();
  if (!v || /^(javascript|data|blob):/i.test(v)) return false;
  return /\.m3u8(?:[?#]|$)/i.test(v);
}

function isHttpUrl(u) {
  if (!u || typeof u !== 'string') return false;
  return /^https?:\/\/[^/\s]+\/\S*/i.test(u.trim()) || /^https?:\/\/[^/\s]+$/i.test(u.trim());
}

/**
 * Extensiones de vídeo directo que el reproductor nativo de Stremio abre como
 * `url` (sin el proxy de cabeceras que sí necesita HLS). La lista es la única
 * fuente de verdad: `directMedia.js`, el pipeline y `addon.js` la comparten.
 */
const DIRECT_VIDEO_RE = /\.(?:mp4|m4v|mkv|webm|mov)(?:[?#]|$)/i;
const MEDIA_EXT_RE = /\.(mp4|m4v|mkv|webm|mov)(?:[?#]|$)/i;

/** Extensión real del archivo directo ('' si es HLS o una web). */
function mediaExt(u) {
  const m = MEDIA_EXT_RE.exec(String(u || ''));
  return m ? m[1].toLowerCase() : '';
}

/**
 * HLS sin extensión `.m3u8`: `?format=m3u8`, `?type=hls`,
 * `manifest(format=m3u8-aapl)` o rutas `/hls/master`. Algunos CDNs y
 * agregadores (Vimeus, VideoAPI, TONPlayer) entregan la playlist así.
 */
function isHlsLikeUrl(u) {
  const v = String(u || '').trim();
  if (!isHttpUrl(v)) return false;
  try {
    const p = new URL(v);
    const path = decodeURIComponent(p.pathname).toLowerCase();
    const query = p.search.toLowerCase();
    if (/\.m3u8?$/.test(path) || path.includes('.m3u8/') || path.includes('(format=m3u8')) return true;
    if (/[?&](?:format|type|output|protocol)=hls\b/.test(query)) return true;
    if (/[?&](?:format|file|source|url)=[^&]*m3u8/i.test(query)) return true;
    if (/\/(?:hls|manifest|playlist)\/(?:master|index|playlist|media)(?:[/?]|$)/i.test(path)) return true;
  } catch (_) { /* URL inválida */ }
  return false;
}

/** ¿Es un enlace reproducible por URL: HLS (o HLS camuflado) o archivo directo? */
function isMediaUrl(u) {
  const v = String(u || '').trim();
  if (!isHttpUrl(v)) return false;
  return isHlsUrl(v) || isHlsLikeUrl(v) || !!mediaExt(v);
}

/** Quita claves/tokens de URLs antes de loguear o devolver diagnósticos. */
function redactSecrets(text) {
  return String(text || '')
    .replace(/([?&](?:view_key|api_key|access_token|token|key|signature|sig|auth)=)[^&#\s"'<>]*/gi, '$1[REDACTADO]')
    .replace(/\b(?:Bearer\s+)[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTADO]');
}

/** Calidad solo si hay marcador explícito (no inventar). */
function qualityFromUrl(u) {
  const path = String(u || '').split(/[?#]/)[0].toLowerCase();
  const m = path.match(/(?:^|[\/_.\-])(2160p|1080p|720p|480p|360p|240p|4k)(?=[\/_.\-]|$)/);
  if (!m) return 'Auto';
  if (m[1] === '2160p' || m[1] === '4k') return '4K';
  return m[1];
}

function qualityRank(q) {
  const order = { '4K': 6, '1080p': 5, '720p': 4, '480p': 3, '360p': 2, '240p': 1, SD: 1, Auto: 0, HD: 3 };
  return order[String(q)] ?? 0;
}

const SERVER_ALIASES = {
  filemoon: 'Filemoon',
  do7go: 'Do7Go',
  ds2play: 'DS2Play',
  vidhide: 'Vidhide',
  vhide: 'Vidhide',
  streamhide: 'StreamHide',
  streamwish: 'StreamWish',
  strwish: 'StreamWish',
  wishfast: 'StreamWish',
  wishembed: 'StreamWish',
  flaswish: 'FlasWish',
  sfastwish: 'StreamWish',
  kswish: 'StreamWish',
  voe: 'VOE',
  lulu: 'Lulu',
  lulustream: 'LuluStream',
  luluvdo: 'LuluVdo',
  cybervynx: 'CyberVynx',
  listeamed: 'Listeamed',
  byse: 'Byse',
  myvidplay: 'Byse',
  filelions: 'FileLions',
  streamlare: 'StreamLare',
  vidmoly: 'VidMoly',
  vidplay: 'VidPlay',
};

/** Nombre bonito de servidor a partir de un hostname. */
function prettyServer(hostOrUrl) {
  const h = hostOrUrl.includes('://') || hostOrUrl.includes('/') ? hostOf(hostOrUrl) : String(hostOrUrl).toLowerCase();
  const root = h.replace(/^www\./, '').split('.')[0];
  if (SERVER_ALIASES[root]) return SERVER_ALIASES[root];
  for (const key of Object.keys(SERVER_ALIASES)) {
    if (h.includes(key)) return SERVER_ALIASES[key];
  }
  if (!root) return 'Servidor';
  return root.charAt(0).toUpperCase() + root.slice(1);
}

/** Idioma del audio según el título/slug. */
function langOf(text) {
  const t = String(text || '');
  if (/\blatino\b/i.test(t)) return 'Latino';
  if (/\bcastellano\b/i.test(t)) return 'Castellano';
  return 'Sub Español';
}

function slugify(v) {
  return String(v || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' y ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
}

function normText(v) {
  return String(v || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñü ]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** pMap con concurrencia limitada que NUNCA rechaza: errores => null. */
async function pMap(items, fn, concurrency = 3) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length).fill(null);
  if (!list.length) return out;
  let idx = 0;
  const workers = new Array(Math.max(1, Math.min(concurrency, list.length))).fill(0).map(async () => {
    while (idx < list.length) {
      const i = idx++;
      try {
        out[i] = await fn(list[i], i);
      } catch (_) {
        out[i] = null;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

function withTimeout(promise, ms, label = 'timeout') {
  let timer = null;
  const t = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(String(label));
      e.code = 'TIMEOUT';
      reject(e);
    }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, t]).finally(() => { if (timer) clearTimeout(timer); });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function dedupeBy(arr, keyFn) {
  const seen = new Set();
  const out = [];
  for (const x of arr || []) {
    if (!x) continue;
    const k = keyFn(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

function log(tag, ...args) {
  try { console.log(`[${tag}]`, ...args); } catch (_) {}
}

/**
 * Adjunta diagnóstico a una lista sin alterar su forma (sigue siendo Array,
 * no se serializa en JSON). Lo lee el pipeline para `/debug`.
 */
function tagDiag(arr, diag) {
  try {
    Object.defineProperty(arr, 'diag', { value: diag, enumerable: false, configurable: true });
  } catch (_) {}
  return arr;
}

module.exports = {
  DESKTOP_UA,
  MOBILE_UA,
  decodeHtml,
  stripTags,
  absoluteUrl,
  hostOf,
  originOf,
  isHlsUrl,
  isHttpUrl,
  isMediaUrl,
  isHlsLikeUrl,
  mediaExt,
  redactSecrets,
  DIRECT_VIDEO_RE,
  MEDIA_EXT_RE,
  isAdUrl,
  qualityFromUrl,
  qualityRank,
  prettyServer,
  langOf,
  slugify,
  normText,
  pMap,
  withTimeout,
  sleep,
  dedupeBy,
  log,
  tagDiag,
};
