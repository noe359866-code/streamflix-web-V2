'use strict';

/**
 * Fuentes de películas y series en español.
 *
 *   vpu  VerPelículasUltra  https://verpeliculasultra.com  DLE (DataLife Engine,
 *        plantilla `vpu`). Buscador `index.php?do=search&subaction=search&story=`,
 *        fichas `/<categoria>/<id>-<slug>.html`. Los reproductores no están en
 *        `<iframe>`: cada opción es un botón con `data-src` (o `data-u` en
 *        base64) que el JS convierte en iframe al pulsar PLAY. Hosts vistos:
 *        waaw1.tv, iplayerhls.com, vpge.link, streamwish.to.
 *
 *   cv3  Cuevana 3         https://cuevana3c.pro  SPA con catálogo TMDB.
 *        Buscador `/explorar?s=`, fichas `/pelicula/<slug>` y `/serie/<slug>`,
 *        temporadas `/serie/<slug>/temporada-N` y episodios
 *        `/serie/<slug>/episodio-<S>x<E>`. El reproductor va cifrado: cada
 *        servidor es `<li data-server="https://<host>/?token=<TK>">` y la
 *        página del token trae un JS con `servers` + `key`; el embed real es
 *        `servers[token[0]] + XOR(atob(token.slice(1)), key)`.
 *
 *   pj  PelisJuanita   https://pelisjuanita.org   API REST propia
 *        (`/api/rest/v1/…`) + player `videoapp.mov/e/tv/<id>/<s>/<e>` que
 *        incrusta un iframe de `vimeos.net` con el master HLS en el HTML.
 *
 *   lm  LaMovie        https://lamovie.org        WordPress + SPA React.
 *        API `wp-api/v1`: `/search?q=`, `/player?postId=` y
 *        `/single/episodes/list?_id=`. Fichas `/peliculas/<slug>` y
 *        `/series/<slug>`; los embeds salen de Vimeos.
 *
 * Estado comprobado contra los sitios (2026-10):
 *   pv-vpu ✅ películas. HLS verificado (iplayerhls 720p, CDN de waaw).
 *   pv-cv3 ✅ películas y series. HLS verificado (720p, hosts del propio
 *           player cifrado).
 *   pv-pj  ✅ películas y series. HLS verificado (Vimeos 720p).
 *   pv-lm  ✅ películas. HLS verificado (Vimeos 720p); su buscador no
 *           devuelve series.
 */

const { getPage, getPageFallback } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList, collectM3u8 } = require('./resolvers');
const {
  stripTags, decodeHtml, absoluteUrl, hostOf, isHlsUrl,
  qualityFromUrl, prettyServer, DESKTOP_UA, log, tagDiag,
} = require('./util');

const env = (name, def) => String(process.env[name] || def).replace(/\/+$/, '');

// ---------------------------------------------------------------------------
// Sitios
// ---------------------------------------------------------------------------

const SITES = [
  {
    key: 'vpu',
    label: 'VerPelículasUltra',
    base: () => env('VPU_BASE', 'https://verpeliculasultra.com'),
    searchPath: (q) => `/index.php?do=search&subaction=search&story=${encodeURIComponent(q)}`,
    movies: true,
    on: true,
  },
  {
    key: 'cv3',
    label: 'Cuevana 3',
    base: () => env('CUEVANA3_BASE', 'https://cuevana3c.pro'),
    searchPath: (q) => `/explorar?s=${encodeURIComponent(q)}`,
    movies: true,
    episodes: true,
    on: true,
  },
  {
    key: 'pj',
    label: 'PelisJuanita',
    base: () => env('PELISJUANITA_BASE', 'https://pelisjuanita.org'),
    searchPath: (q) => `/api/rest/v1/search?q=${encodeURIComponent(q)}`,
    movies: true,
    episodes: true,
    on: true,
  },
  {
    key: 'lm',
    label: 'LaMovie',
    base: () => env('LAMOVIE_BASE', 'https://lamovie.org'),
    searchPath: (q) => `/wp-api/v1/search?q=${encodeURIComponent(q)}`,
    movies: true,
    episodes: true,
    on: true,
  },
];

const ALL_KEYS = SITES.map((s) => s.key);

function enabledKeys() {
  const raw = String(process.env.PELIS_SITES || '').trim();
  if (!raw) return SITES.filter((s) => s.on).map((s) => s.key);
  if (/^(all|todas)$/i.test(raw)) return ALL_KEYS;
  return raw.split(',')
    .map((x) => x.trim().toLowerCase().replace(/^pv-/, ''))
    .filter((k) => ALL_KEYS.includes(k));
}

const ACTIVE_SITES = SITES.filter((s) => enabledKeys().includes(s.key));
const siteOf = (key) => SITES.find((s) => s.key === key) || SITES[0];

// ---------------------------------------------------------------------------
// Red: cortacircuitos + lectores de respaldo
// ---------------------------------------------------------------------------

const BREAKER_MS = Number(process.env.PELIS_BREAKER_MS || 10 * 60 * 1000);
const breakers = new Map();
const READERS_FORCED = process.env.PELIS_READERS === '1';

const breakerOpen = (site, scope) => {
  const b = breakers.get(`${site.key}:${scope}`);
  return !!(b && b.until > Date.now());
};

function tripBreaker(site, scope, why) {
  breakers.set(`${site.key}:${scope}`, { until: Date.now() + BREAKER_MS, why });
  log(site.label, `en pausa ${Math.round(BREAKER_MS / 1000)}s:`, why);
}

function resetBreakers() {
  breakers.clear();
  searchCache.clear();
  metaCache.clear();
  epsCache.clear();
}

function isChallengeError(e) {
  if (!e) return false;
  if (e.challenge || e.blocked) return true;
  if (e.status === 403 || e.status === 429 || e.status === 503 || e.status === 504) return true;
  return /cloudflare|just a moment|challenge|captcha|attention required/i
    .test(`${e.message || ''} ${e.snippet || ''}`);
}

function challengeError(site, e) {
  const err = new Error(
    `${site.label} no responde a esta IP (${(e && e.status) || 'red'}). `
    + 'Suele ser Cloudflare o el sitio caído: prueba PELIS_UA/PELIS_COOKIE '
    + 'de un navegador validado o PELIS_READERS=1.',
  );
  err.challenge = true;
  err.status = (e && e.status) || 0;
  return err;
}

function siteHeaders(extra) {
  const h = { ...(extra || {}) };
  const ua = String(process.env.PELIS_UA || '').trim();
  const cookie = String(process.env.PELIS_COOKIE || '').trim();
  if (ua) h['User-Agent'] = ua;
  if (cookie) h.Cookie = cookie;
  return h;
}

async function fetchPage(site, url, opts = {}) {
  const { referer = `${site.base()}/`, timeoutMs = 12000, headers = {} } = opts;
  const h = siteHeaders(headers);
  if (READERS_FORCED) return getPageFallback(url, { referer, timeoutMs, headers: h });
  try {
    return await getPage(url, { referer, timeoutMs, headers: h });
  } catch (e) {
    if (isChallengeError(e)) throw e;
    return getPageFallback(url, { referer, timeoutMs, headers: h });
  }
}

/**
 * GET con dos redes de seguridad:
 *   1. `getPage` directo; si falla por red, el lector de texto.
 *   2. ante un 403 de Cloudflare, un último intento por el lector: algunos
 *      sitios devuelven el HTML completo por ahí aunque el fetch directo dé 403.
 * Solo si ambos fallan se abre el cortacircuitos.
 */
async function read(site, url, scope, opts = {}) {
  if (breakerOpen(site, scope)) {
    const e = new Error(`${site.label}: en pausa tras un fallo`);
    e.challenge = true;
    throw e;
  }
  let directo = null;
  try {
    return await fetchPage(site, url, opts);
  } catch (e) {
    directo = e;
    if (!isChallengeError(e)) throw e;
  }
  try {
    const viaReader = await getPageFallback(url, {
      referer: `${site.base()}/`,
      timeoutMs: 20000,
      headers: siteHeaders(opts.headers),
    });
    if (viaReader && viaReader.body && !/just a moment|attention required|cf-browser-verification/i.test(viaReader.body)) {
      log(site.label, 'vía lector:', url);
      return viaReader;
    }
  } catch (e) {
    log(site.label, 'lector:', e.message);
  }
  tripBreaker(site, scope, directo.message);
  throw challengeError(site, directo);
}

// ---------------------------------------------------------------------------
// Utilidades de parseo
// ---------------------------------------------------------------------------

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const epsCache = new Cache(30 * 60 * 1000, 300);

function metaContent(html, prop) {
  const s = String(html || '');
  const a = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${prop}["'][^>]*\\bcontent\\s*=\\s*["']([^"']*)["']`, 'i');
  const b = new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${prop}["']`, 'i');
  return decodeHtml(((a.exec(s) || b.exec(s) || [])[1] || '')).trim();
}

function cleanTitle(raw) {
  let t = stripTags(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/^ver\s+/i, '')
    .replace(/^pel[ií]cula\s+/i, '')
    .replace(/\s*[-–|]\s*(?:pelis\w*|cine\w*|cuevana\w*|verpeliculas\w*|lamovie|online)\b.*$/i, '')
    .replace(/\s+online\s*(?:gratis|hd|completo|latino|castellano)?\b.*$/i, '')
    .replace(/\s*\(\s*((?:19|20)\d{2})\s*\)\s*$/, '');
  // "… Gratis", "… HD", "… online" tras quitar la coletilla del sitio.
  for (let i = 0; i < 2; i += 1) {
    t = t.replace(/\s+(?:gratis|completa?|online|hd|latino|castellano|subtitulada?)\s*$/i, '');
  }
  return t.trim();
}

function yearOf(text) {
  const m = /\b((?:19|20)\d{2})\b/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

/** Título aproximado a partir de la URL (`/pelicula-12/animales/` -> Animales). */
function titleFromSlug(url) {
  const parts = String(url || '').split('?')[0].split('#')[0]
    .split('/').filter(Boolean);
  const last = parts[parts.length - 1] || '';
  const prev = parts[parts.length - 2] || '';
  const raw = /^\d+$/.test(last) || last.length < 3 ? prev : last;
  const words = decodeURIComponent(raw)
    .replace(/\.html?$/i, '')
    .replace(/-(?:19|20)\d{2}$/g, '')
    .replace(/^\d+-(?:19|20)\d{2}$/g, '')
    .replace(/^\d+-/g, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return cleanTitle(words.replace(/(^|\s)(\p{L})/gu, (m, sp, ch) => sp + ch.toUpperCase()));
}

function titleFromHtml(html) {
  const h1 = /(<h1[^>]*>[\s\S]{0,240}?<\/h1>)/i.exec(String(html || ''));
  return cleanTitle(metaContent(html, 'og:title') || (h1 ? h1[1] : ''));
}

/** Quita un año suelto al final del título (lo pone el sitio en el <title>). */
function stripYear(title, year) {
  const y = year || yearOf(title);
  if (!y) return title;
  return String(title || '').replace(new RegExp(`\\s+${y}$`), '').trim();
}

const AD_HOSTS = /(youtube\.com|youtu\.be|googletagmanager|google-analytics|doubleclick|facebook\.com\/plugins|disqus|adsbygoogle|mc\.yandex)/i;

/** iframes, también los diferidos (`data-src`, `data-lazy-src`). */
function iframesOf(html, base) {
  const out = [];
  const seen = new Set();
  const src = String(html || '');
  const re = /<iframe\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(src))) {
    const attrs = m[1];
    const u = /(?:^|\s)(?:src|data-src|data-lazy-src)\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!u) continue;
    const url = absoluteUrl(decodeHtml(u[1]), base);
    if (!url || !/^https?:/i.test(url) || AD_HOSTS.test(url) || seen.has(url)) continue;
    seen.add(url);
    const lang = /(?:latino|castellano|español|subtitulado|sub)/i.exec(attrs);
    out.push({ url, server: prettyServer(hostOf(url)), lang: lang ? lang[0] : '' });
  }
  return out;
}

/** Fichas listadas en un buscador: ancla + imagen + texto. */
function cardsFrom(html, base, pattern) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,700}?)<\/a>/gi;
  const src = String(html || '');
  let m;
  while ((m = re.exec(src))) {
    const href = decodeHtml(m[1]);
    if (!pattern.test(href)) continue;
    const url = absoluteUrl(href, base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const inner = m[2];
    const img = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(inner);
    const alt = /<img\b[^>]*\balt\s*=\s*["']([^"']*)["']/i.exec(inner);
    const title = cleanTitle((alt && alt[1]) || stripTags(inner)) || titleFromSlug(url);
    if (!title) continue;
    out.push({
      title,
      url,
      poster: img ? absoluteUrl(decodeHtml(img[1]), base) : undefined,
      year: yearOf(stripTags(inner)) || yearOf(title),
    });
  }
  return out;
}

const pathOf = (ref) => String(ref || '')
  .replace(/^(?:movie|series):/i, '')
  .replace(/^\/+/, '');

function finish(site, list, want, diag) {
  const out = [];
  const seen = new Set();
  for (const r of list || []) {
    if (!r || !isHlsUrl(r.url) || seen.has(r.url)) continue;
    seen.add(r.url);
    out.push({
      audio: r.audio || 'Latino',
      source: site.label,
      season: want.season,
      episode: want.movie ? null : want.episode,
      ...r,
    });
  }
  diag.hls = out.length;
  if (!out.length && !diag.reason) diag.reason = 'sin .m3u8 en los reproductores';
  return tagDiag(out, diag);
}

function b64decode(raw) {
  try {
    const txt = Buffer.from(String(raw), 'base64').toString('utf8');
    return /^[\x20-\x7E\s]+$/.test(txt) ? txt : '';
  } catch (_) {
    return '';
  }
}

// ---------------------------------------------------------------------------
// VerPelículasUltra (DLE)
// ---------------------------------------------------------------------------

const VPU_FICHA = /\/[a-z0-9-]+\/\d+-[a-z0-9-]+\.html$/i;

function vpuParseSearch(html, base) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href="([^"]+)"[^>]*\btitle="([^"]*)"[^>]*>([\s\S]{0,500}?)<\/a>/gi;
  const src = String(html || '');
  let m;
  while ((m = re.exec(src))) {
    const href = decodeHtml(m[1]);
    if (!VPU_FICHA.test(href)) continue;
    const url = absoluteUrl(href, base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const inner = m[3];
    const img = /<img\b[^>]*\bsrc="([^"]+)"/i.exec(inner);
    const alt = /<img\b[^>]*\balt="([^"]*)"/i.exec(inner);
    const title = cleanTitle(decodeHtml(m[2]) || (alt && alt[1]) || '') || titleFromSlug(url);
    if (!title) continue;
    out.push({
      title,
      url,
      poster: img ? absoluteUrl(decodeHtml(img[1]), base) : undefined,
      year: yearOf(inner) || yearOf(title),
      kind: 'movie',
      ref: `movie:${url.replace(base, '').replace(/^\/+/, '')}`,
    });
  }
  return out.slice(0, 14);
}

/** Servidores: `data-src` (URL) y `data-u` (URL en base64) de cada opción. */
function vpuServers(html, base) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const url = absoluteUrl(decodeHtml(raw), base);
    if (!url || !/^https?:/i.test(url) || AD_HOSTS.test(url) || seen.has(url)) return;
    seen.add(url);
    out.push({ url, server: prettyServer(hostOf(url)) });
  };
  const src = String(html || '');
  for (const m of src.matchAll(/data-(?:src|u)="([^"]+)"/gi)) {
    const raw = m[1];
    if (/^https?:/i.test(raw)) push(raw);
    else {
      const dec = b64decode(raw);
      if (/^https?:\/\//i.test(dec)) push(dec);
    }
  }
  for (const f of iframesOf(src, base)) push(f.url);
  return out;
}

function vpuParseDetail(html, base) {
  const s = String(html || '');
  const year = yearOf(metaContent(s, 'og:title') || (/(<title[^>]*>[\s\S]{0,200}?<\/title>)/i.exec(s) || [])[1] || '');
  return {
    title: stripYear(titleFromHtml(s), year),
    poster: absoluteUrl(metaContent(s, 'og:image'), base),
    description: metaContent(s, 'og:description') || metaContent(s, 'description'),
    year,
    servers: vpuServers(s, base),
  };
}

async function vpuSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return vpuParseSearch(page.body, b);
}

async function vpuMeta(site, ref) {
  const b = site.base();
  const path = pathOf(ref);
  const url = /^https?:/i.test(path) ? path : `${b}/${path}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const d = vpuParseDetail(page.body, b);
  if (!d.title) throw new Error(`VerPelículasUltra: ficha no encontrada (${ref})`);
  return { ...d, kind: 'movie', url };
}

async function vpuStreams(site, ref, want, opts = {}) {
  const meta = await vpuMeta(site, ref);
  const diag = { site: site.key, page: meta.url, servers: meta.servers.length };
  if (!meta.servers.length) {
    diag.reason = 'la ficha no publica reproductores';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(meta.servers.slice(0, 6), {
    referer: meta.url, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag);
}

// ---------------------------------------------------------------------------
// Cuevana 3 (player cifrado con token)
// ---------------------------------------------------------------------------

const CV3_FICHA = /\/(?:pelicula|serie)\/[a-z0-9-]+/i;

function cv3ParseSearch(html, base) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href="([^"]*\/(?:pelicula|serie)\/[^"]+)"[^>]*>([\s\S]{0,800}?)<\/a>/gi;
  const src = String(html || '');
  let m;
  while ((m = re.exec(src))) {
    const url = absoluteUrl(decodeHtml(m[1]), base);
    if (!url || seen.has(url) || !CV3_FICHA.test(url)) continue;
    seen.add(url);
    const inner = m[2];
    const p = /<p[^>]*>([\s\S]{0,160}?)<\/p>/i.exec(inner);
    const alt = /<img\b[^>]*\balt="([^"]*)"/i.exec(inner);
    const img = /<img\b[^>]*\bsrc="?([^"\s>]+)"?/i.exec(inner);
    const span = /<span class="year[^"]*"[^>]*>([^<]*)<\/span>/i.exec(inner);
    const title = cleanTitle((p && stripTags(p[1])) || (alt && alt[1].replace(/^película\s+/i, '')) || '')
      || titleFromSlug(url);
    if (!title) continue;
    const kind = /\/serie\//i.test(url) ? 'series' : 'movie';
    const slug = url.replace(base, '').replace(/^\/(?:pelicula|serie)\//, '').replace(/\/+$/, '');
    out.push({
      title,
      url,
      poster: img ? absoluteUrl(decodeHtml(img[1]), base) : undefined,
      year: yearOf(span ? span[1] : '') || yearOf(title),
      kind,
      ref: `${kind}:${slug}`,
    });
  }
  return out.slice(0, 14);
}

/**
 * Extrae del JS del reproductor el mapa de servidores y la clave XOR.
 * El sitio la parte en trozos: `key = 'a45f04ce'+'-'+'2394'+…`.
 */
function cv3ParsePlayerScript(html) {
  const s = String(html || '');
  const servers = {};
  const sm = /servers\s*=\s*\{([\s\S]{0,800}?)\}/.exec(s);
  if (sm) {
    for (const m of sm[1].matchAll(/(\d+)\s*:\s*['"]([^'"]+)['"]/g)) servers[m[1]] = decodeHtml(m[2]);
  }
  const km = /key\s*=\s*((?:['"][^'"]*['"]\s*\+?\s*)+)/.exec(s);
  const key = km ? [...km[1].matchAll(/['"]([^'"]*)['"]/g)].map((m) => decodeHtml(m[1])).join('') : '';
  return { servers, key };
}

/** `<?token=…>` de la ficha (URL absoluta del host del player). */
function cv3ParseTokens(html, base) {
  const out = [];
  const seen = new Set();
  for (const m of String(html || '').matchAll(/https?:\/\/[a-z0-9.-]+\/\?token=([A-Za-z0-9_-]+)/gi)) {
    const token = m[1];
    if (seen.has(token)) continue;
    seen.add(token);
    out.push({ token, url: absoluteUrl(m[0], base), id: token[0], payload: token.slice(1) });
  }
  return out;
}

/** `servers[token[0]] + XOR(atob(token.slice(1)), key)` — igual que el player. */
function cv3DecodeToken(token, servers, key) {
  if (!token || !servers || !key) return '';
  const prefix = servers[String(token)[0]];
  if (!prefix) return '';
  const decoded = Buffer.from(String(token).slice(1), 'base64').toString('latin1');
  let out = '';
  for (let i = 0; i < decoded.length; i += 1) {
    out += String.fromCharCode(decoded.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  }
  return prefix + out;
}

async function cv3Embeds(site, pageHtml, pageUrl) {
  const tokens = cv3ParseTokens(pageHtml, site.base());
  if (!tokens.length) return [];
  const player = await read(site, tokens[0].url, 'content', { referer: pageUrl, timeoutMs: 15000 });
  const { servers, key } = cv3ParsePlayerScript(player.body);
  if (!key || !Object.keys(servers).length) return [];
  const out = [];
  const seen = new Set();
  for (const t of tokens) {
    const url = cv3DecodeToken(t.token, servers, key);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, server: prettyServer(hostOf(url)) });
  }
  return out;
}

async function cv3Search(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return cv3ParseSearch(page.body, b);
}

async function cv3Meta(site, ref) {
  const b = site.base();
  const [kind, ...rest] = String(ref || '').split(':');
  const slug = rest.join(':') || kind;
  const isSeries = kind === 'series';
  const url = `${b}/${isSeries ? 'serie' : 'pelicula'}/${encodeURIComponent(slug)}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const year = yearOf(metaContent(page.body, 'og:title')) || yearOf(slug);
  return {
    title: stripYear(titleFromHtml(page.body), year) || titleFromSlug(url),
    poster: absoluteUrl(metaContent(page.body, 'og:image'), b),
    description: metaContent(page.body, 'og:description') || metaContent(page.body, 'description'),
    year,
    kind: isSeries ? 'series' : 'movie',
    slug,
    url,
  };
}

/** Episodios de `/serie/<slug>/temporada-N` (`/serie/<slug>/episodio-<S>x<E>`) */
async function cv3Episodes(site, ref, season = 1) {
  const [, ...rest] = String(ref || '').split(':');
  const slug = rest.join(':') || String(ref || '');
  return epsCache.getOrSet(`pv:cv3:eps:${slug}:${season}`, async () => {
    const b = site.base();
    const url = `${b}/serie/${encodeURIComponent(slug)}/temporada-${season}`;
    const page = await read(site, url, 'content', { referer: `${b}/serie/${slug}`, timeoutMs: 20000 })
      .catch(() => null);
    if (!page) return [];
    const out = [];
    const seen = new Set();
    const re = /href="([^"]*\/serie\/[^"]+\/episodio-(\d+)x(\d+)[^"]*)"/gi;
    let m;
    while ((m = re.exec(page.body))) {
      const link = absoluteUrl(decodeHtml(m[1]), b);
      if (!link || seen.has(link)) continue;
      seen.add(link);
      out.push({
        season: Number(m[2]) || season,
        episode: Number(m[3]) || out.length + 1,
        url: link,
      });
    }
    return out;
  });
}

async function cv3Streams(site, ref, want, opts = {}) {
  const meta = await cv3Meta(site, ref);
  const diag = { site: site.key, page: meta.url };
  let pageUrl = meta.url;
  if (!want.movie) {
    const eps = await cv3Episodes(site, ref, want.season);
    diag.episodes = eps.length;
    const hit = eps.find((e) => Number(e.season) === Number(want.season) && Number(e.episode) === Number(want.episode));
    if (!hit) {
      diag.reason = `episodio T${want.season}E${want.episode} no publicado`;
      return tagDiag([], diag);
    }
    pageUrl = hit.url;
    diag.episodeUrl = pageUrl;
  }
  const page = await read(site, pageUrl, 'content', { referer: meta.url, timeoutMs: 15000 });
  const embeds = await cv3Embeds(site, page.body, pageUrl);
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = 'el player no publicó servidores descifrables';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 8), {
    referer: pageUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag);
}

// ---------------------------------------------------------------------------
// PelisJuanita (API propia)
// ---------------------------------------------------------------------------

const PJ_TMDB = 'https://image.tmdb.org/t/p';

function pjPoster(path, size = 'w500') {
  const p = String(path || '');
  if (!p) return undefined;
  return /^https?:\/\//i.test(p) ? p : `${PJ_TMDB}/${size}${p}`;
}

const pjKind = (k) => (String(k || '').toLowerCase().startsWith('serie') ? 'series' : 'movie');

function pjHit(item) {
  const kind = pjKind(item.kind || item.type);
  return {
    title: cleanTitle(item.title || item.name || ''),
    year: Number(item.year) || yearOf(item.release_date || item.first_air_date),
    poster: pjPoster(item.poster_path),
    slug: item.slug,
    kind,
    ref: `${kind}:${item.slug}`,
  };
}

function pjParseSearch(json) {
  const items = (json && (json.items || (json.data && json.data.items))) || [];
  return items.map(pjHit).filter((x) => x.slug && x.title).slice(0, 14);
}

async function pjJson(site, path, scope, timeoutMs = 15000) {
  const b = site.base();
  const page = await read(site, `${b}${path}`, scope, {
    referer: `${b}/`, timeoutMs, headers: { Accept: 'application/json' },
  });
  try {
    return JSON.parse(page.body);
  } catch (_) {
    throw new Error('PelisJuanita: respuesta no JSON');
  }
}

async function pjSearch(site, query) {
  return pjParseSearch(await pjJson(site, site.searchPath(query), 'search'));
}

function pjRefParts(ref) {
  const [kind, ...rest] = String(ref || '').split(':');
  const slug = rest.join(':') || kind;
  return { kind: pjKind(kind), slug };
}

async function pjMeta(site, ref) {
  const b = site.base();
  const { kind, slug } = pjRefParts(ref);
  const json = await pjJson(site, `/api/rest/v1/content/${kind}/${encodeURIComponent(slug)}`, 'content', 20000);
  const item = json.item || json;
  if (!item || !item.title) throw new Error(`PelisJuanita: ficha no encontrada (${slug})`);
  return {
    title: cleanTitle(item.title),
    poster: pjPoster(item.poster_path),
    background: pjPoster(item.backdrop_path, 'w1280'),
    description: stripTags(item.overview || json.overview || ''),
    year: Number(item.year) || yearOf(item.release_date || item.first_air_date),
    kind,
    url: `${b}${item.url || (kind === 'series' ? '/serie/' : '/pelicula/') + slug}`,
    playerUrl: kind === 'movie' ? (item.player_url || '') : '',
    itemId: item.catalog_item_id || json.catalog_item_id,
  };
}

async function pjEpisodes(site, ref, season = 1) {
  const { slug, kind } = pjRefParts(ref);
  if (kind !== 'series') return [];
  return epsCache.getOrSet(`pv:pj:eps:${slug}:${season}`, async () => {
    const meta = await pjMeta(site, ref);
    if (!meta.itemId) return [];
    const out = [];
    for (let page = 1; page <= 3; page++) {
      // eslint-disable-next-line no-await-in-loop
      const json = await pjJson(
        site,
        `/api/rest/v1/episodes?item_id=${meta.itemId}&season=${season}&limit=60&page=${page}`,
        'content',
      ).catch(() => null);
      if (!json) break;
      const eps = json.episodes || [];
      for (const e of eps) {
        out.push({
          season: Number(e.season) || season,
          episode: Number(e.episode) || out.length + 1,
          playerUrl: e.player_url || '',
          title: e.title || '',
        });
      }
      if (eps.length < 60) break;
    }
    return out;
  });
}

async function pjStreams(site, ref, want, opts = {}) {
  const meta = await pjMeta(site, ref);
  const diag = { site: site.key, page: meta.url };
  let playerUrl = meta.playerUrl;
  if (!want.movie) {
    const eps = await pjEpisodes(site, ref, want.season);
    diag.episodes = eps.length;
    const hit = eps.find((e) => Number(e.season) === Number(want.season) && Number(e.episode) === Number(want.episode))
      || eps.find((e) => Number(e.episode) === Number(want.episode));
    if (hit && hit.playerUrl) playerUrl = hit.playerUrl;
    else diag.reason = `episodio T${want.season}E${want.episode} sin player`;
  }
  if (!playerUrl) {
    diag.reason = diag.reason || 'la ficha no publica player';
    return tagDiag([], diag);
  }
  diag.player = playerUrl;
  const page = await read(site, playerUrl, 'content', { referer: meta.url, timeoutMs: 15000 });
  const embeds = iframesOf(page.body, page.url);
  diag.embeds = embeds.length;
  if (!embeds.length) {
    const media = collectM3u8(page.body, page.url);
    if (media.length) {
      return finish(site, media.map((u) => ({
        url: u, quality: qualityFromUrl(u), server: prettyServer(hostOf(u)),
      })), want, diag);
    }
    diag.reason = 'el player no incrusta reproductores';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 4), {
    referer: playerUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag);
}

// ---------------------------------------------------------------------------
// LaMovie (SPA + wp-api)
// ---------------------------------------------------------------------------

function lmHit(post) {
  const kind = String(post.type || '').toLowerCase().startsWith('serie') ? 'series' : 'movie';
  return {
    title: cleanTitle(post.title || ''),
    year: yearOf(post.release_date) || yearOf(post.title),
    poster: post.images && post.images.poster
      ? absoluteUrl(post.images.poster, 'https://lamovie.org')
      : undefined,
    slug: post.slug,
    id: post._id,
    kind,
    ref: `${kind}:${post._id}:${post.slug}`,
  };
}

function lmParseSearch(json) {
  const posts = (json && json.data && (json.data.posts || json.data.items)) || [];
  return posts.map(lmHit).filter((x) => x.slug && x.title).slice(0, 14);
}

async function lmSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', {
    referer: `${b}/`, timeoutMs: 15000, headers: { Accept: 'application/json' },
  });
  let json = null;
  try {
    json = JSON.parse(page.body);
  } catch (_) {
    throw new Error('LaMovie: respuesta no JSON');
  }
  return lmParseSearch(json);
}

function lmRefParts(ref) {
  const parts = String(ref || '').split(':');
  return {
    kind: parts[0] === 'series' ? 'series' : 'movie',
    id: parts[1] || '',
    slug: parts.slice(2).join(':') || '',
  };
}

async function lmMeta(site, ref) {
  const b = site.base();
  const { kind, id, slug } = lmRefParts(ref);
  const url = `${b}/${kind === 'series' ? 'series' : 'peliculas'}/${encodeURIComponent(slug)}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const title = titleFromHtml(page.body);
  return {
    title: title || cleanTitle(slug),
    poster: absoluteUrl(metaContent(page.body, 'og:image'), b),
    description: metaContent(page.body, 'og:description') || metaContent(page.body, 'description'),
    year: yearOf(metaContent(page.body, 'og:title')) || yearOf(slug),
    kind,
    id,
    slug,
    url,
  };
}

/** `/wp-api/v1/player?postId=<_id>` -> embeds (Vimeos, Goodstream, VOE…). */
async function lmPlayer(site, postId) {
  if (!postId) return [];
  const b = site.base();
  const page = await read(site, `${b}/wp-api/v1/player?postId=${encodeURIComponent(postId)}`, 'content', {
    referer: `${b}/`, timeoutMs: 15000, headers: { Accept: 'application/json' },
  });
  let json = null;
  try {
    json = JSON.parse(page.body);
  } catch (_) {
    return [];
  }
  const data = (json && json.data) || json || {};
  const list = data.embeds || [];
  return list
    .filter((e) => e && e.url && !/embed\.html/i.test(e.url))
    .map((e) => ({
      url: absoluteUrl(e.url, b),
      server: e.server || prettyServer(hostOf(e.url)),
      lang: e.lang || '',
      quality: e.quality || '',
    }))
    .filter((e) => e.url);
}

async function lmEpisodes(site, ref, season = 1) {
  const { kind, id, slug } = lmRefParts(ref);
  if (kind !== 'series') return [];
  const key = `pv:lm:eps:${slug}:${season}`;
  const cached = epsCache.get(key);
  if (cached) return cached;
  const b = site.base();
  const page = await read(
    site,
    `${b}/wp-api/v1/single/episodes/list?_id=${encodeURIComponent(id)}&season=${season}&page=1&postsPerPage=60`,
    'content',
    { referer: `${b}/series/${slug}`, timeoutMs: 15000, headers: { Accept: 'application/json' } },
  ).catch(() => null);
  if (!page) return [];
  let json = null;
  try {
    json = JSON.parse(page.body);
  } catch (_) {
    return [];
  }
  const posts = ((json && json.data) || {}).posts || [];
  return epsCache.set(key, posts.map((p) => ({
    season: Number(p.season) || season,
    episode: Number(p.episode || p.number || p.episode_number) || 0,
    postId: p._id,
    title: p.title || '',
  })));
}

async function lmStreams(site, ref, want, opts = {}) {
  const meta = await lmMeta(site, ref);
  const diag = { site: site.key, page: meta.url };
  let embeds = [];
  if (want.movie) {
    embeds = await lmPlayer(site, meta.id);
  } else {
    const eps = await lmEpisodes(site, ref, want.season);
    diag.episodes = eps.length;
    const hit = eps.find((e) => Number(e.season) === Number(want.season) && Number(e.episode) === Number(want.episode))
      || eps.find((e) => Number(e.episode) === Number(want.episode));
    if (hit && hit.postId) embeds = await lmPlayer(site, hit.postId);
    else diag.reason = `episodio T${want.season}E${want.episode} sin ficha`;
  }
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = diag.reason || 'el player no devolvió embeds';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 5), {
    referer: meta.url, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag);
}

// ---------------------------------------------------------------------------
// Interfaz de fuente
// ---------------------------------------------------------------------------

const IMPL = {
  vpu: { search: vpuSearch, meta: vpuMeta, streams: vpuStreams },
  cv3: { search: cv3Search, meta: cv3Meta, streams: cv3Streams },
  pj: { search: pjSearch, meta: pjMeta, streams: pjStreams },
  lm: { search: lmSearch, meta: lmMeta, streams: lmStreams },
};

function createSource(site) {
  return {
    key: `pv-${site.key}`,
    label: site.label,
    site,
    supportsMovies: true,
  };
}

const sourceOf = (key) => createSource(siteOf(key));

async function searchShows(site, query) {
  const q = String(query || '').trim();
  const impl = IMPL[site.key];
  if (q.length < 2 || !impl) return [];
  return searchCache.getOrSet(`pv:search:${site.key}:${q.toLowerCase()}`, () => impl.search(site, q));
}

async function getMeta(site, ref) {
  const impl = IMPL[site.key];
  if (!impl) return null;
  return metaCache.getOrSet(`pv:meta:${site.key}:${ref}`, () => impl.meta(site, ref));
}

async function getEpisodes(site, ref, season = 1) {
  if (site.key === 'pj') return pjEpisodes(site, ref, season);
  if (site.key === 'lm') return lmEpisodes(site, ref, season);
  if (site.key === 'cv3') return cv3Episodes(site, ref, season);
  return [];
}

async function getStreams(site, ref, want = {}, opts = {}) {
  const impl = IMPL[site.key];
  if (!impl) return [];
  const w = {
    season: Number(want.season) || 1,
    episode: Number(want.episode) || 1,
    movie: !!want.movie,
  };
  return impl.streams(site, ref, w, opts);
}

module.exports = {
  SITES,
  ALL_KEYS,
  ACTIVE_SITES,
  siteOf,
  createSource,
  sourceOf,
  searchShows,
  getMeta,
  getEpisodes,
  getStreams,
  isChallengeError,
  breakerOpen,
  resetBreakers,
  // parsers y utilidades (tests)
  cleanTitle,
  cardsFrom,
  iframesOf,
  titleFromSlug,
  b64decode,
  vpuParseSearch,
  vpuParseDetail,
  vpuServers,
  cv3ParseSearch,
  cv3ParsePlayerScript,
  cv3ParseTokens,
  cv3DecodeToken,
  pjParseSearch,
  pjHit,
  lmParseSearch,
  lmHit,
  finish,
};
