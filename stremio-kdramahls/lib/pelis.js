'use strict';

/**
 * Fuentes de películas y series en español.
 *
 *   pf  PelisForte    https://www2.pelisforte.se  WordPress (tema Torofilm).
 *                    Buscador `/?s=`, ficha `/pelicula/<slug>-<id>`; los
 *                    reproductores viven en el atributo `data-src` de los
 *                    `<iframe>` como `https://mp4.nu/?h=<base64>`. Ese host
 *                    redirige (`r.php?h=`) a un `byseraguci.com/e/<code>`,
 *                    que es un frontend Byse: su API entrega el HLS cifrado
 *                    (AES-256-GCM) y lo descifra `lib/resolvers.js`.
 *
 *   ch  CineHDPlus    https://cinehdplus.org       WordPress (tema RevoMovies).
 *                    Buscador `/?s=`, ficha `/pelicula-<id>/<slug>/` con
 *                    pestañas `data-url` a `api.cinehdplus.org/ir/player.php`
 *                    y una cadena de 5 saltos (player → goto → rd → go_ddh →
 *                    redir_ddh) que termina en un formulario cuyo campo `vid`
 *                    es base64 + ROT13 de la URL del embed (normalmente VOE).
 *
 *   pj  PelisJuanita  https://pelisjuanita.org     API REST propia
 *                    `/api/rest/v1/…` (búsqueda, ficha, episodios) y player
 *                    `videoapp.mov/e/tv/<id>/<s>/<e>` que incrusta un iframe
 *                    de `vimeos.net` con el master HLS en el HTML.
 *
 *   lm  LaMovie       https://lamovie.org          WordPress + SPA React.
 *                    API `wp-api/v1`: `/search?q=`, `/player?postId=` y
 *                    `/single/episodes/list?_id=`. Fichas `/peliculas/<slug>`
 *                    y `/series/<slug>`; los embeds salen de Vimeos.
 *
 *   pg  PelisGO       https://pelisgo.online       Next.js detrás de Cloudflare
 *                    (hoy responde «Just a moment…» a IPs de servidor).
 *   pp  PelisPedia    https://pelispedia.mov       Hoy 504/timeout.
 *
 * Estado (comprobado contra los sitios reales, 2026-10):
 *
 *   pv-pj  ✅ películas y series. HLS verificado (Vimeos 720p).
 *   pv-lm  ✅ películas. HLS verificado (Vimeos 720p). Su buscador no
 *          devuelve series, así que en la práctica es solo películas.
 *   pv-pf  ⚠️  la web solo responde a través del lector de texto y todos sus
 *          reproductores acaban en Byse v15 (AES-256-GCM con `key_parts`
 *          derivados en el player), que todavía no sabemos descifrar.
 *   pv-ch  ⚠️  la cadena de 5 saltos se resuelve bien, pero los 5 destinos
 *          (VOE, Mixdrop, Veev, Streamplay, Streamtape) montan el player por
 *          JavaScript y no dejan un .m3u8 accesible.
 *   pv-pg  ⚠️  Cloudflare («Just a moment…») a cualquier IP de servidor.
 *   pv-pp  ⚠️  504/timeout desde servidores.
 *
 * Por eso solo pj y lm vienen activas. Las demás se encienden con
 * `PELIS_SITES=pv-pf,pv-ch,pv-pg,pv-pp` (o `PELIS_SITES=all`) cuando el sitio
 * cambie; el código de parseo y la cadena de CineHDPlus ya están hechos.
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
    key: 'pf',
    label: 'PelisForte',
    base: () => env('PELISFORTE_BASE', 'https://www2.pelisforte.se'),
    searchPath: (q) => `/?s=${encodeURIComponent(q)}`,
    movies: true,
  },
  {
    key: 'ch',
    label: 'CineHDPlus',
    base: () => env('CINEHDPLUS_BASE', 'https://cinehdplus.org'),
    searchPath: (q) => `/?s=${encodeURIComponent(q)}`,
    movies: true,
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
  {
    key: 'pg',
    label: 'PelisGO',
    base: () => env('PELISGO_BASE', 'https://pelisgo.online'),
    searchPath: (q) => `/search?q=${encodeURIComponent(q)}`,
    movies: true,
    cloudflare: true,
  },
  {
    key: 'pp',
    label: 'PelisPedia',
    base: () => env('PELISPEDIA_BASE', 'https://pelispedia.mov'),
    searchPath: (q) => `/?s=${encodeURIComponent(q)}`,
    movies: true,
    cloudflare: true,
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

const ENABLED = enabledKeys();

const ACTIVE_SITES = SITES.filter((s) => ENABLED.includes(s.key));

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
 *   1. `getPage` directo; si falla por red, `getPageFallback` (lector de texto).
 *   2. si el sitio responde 403 de Cloudflare, se prueba el lector otra vez:
 *      pelisforte, por ejemplo, devuelve el HTML completo por ahí. Solo si
 *      ambos fallan se abre el cortacircuitos.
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

/** Petición cruda: devuelve cuerpo y `Location` sin seguir redirecciones. */
async function hop(url, opts = {}) {
  const {
    referer = '', timeoutMs = 12000, form = null, method = 'GET',
  } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const h = siteHeaders({ 'User-Agent': DESKTOP_UA, Accept: '*/*' });
    if (referer) h.Referer = referer;
    let body = null;
    if (form) {
      h['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(url, {
      method: form ? 'POST' : method,
      headers: h,
      body,
      signal: ctrl.signal,
      redirect: 'manual',
    });
    let text = '';
    try {
      text = await res.text();
    } catch (_) {}
    return { status: res.status, url: res.url || url, location: res.headers.get('location') || '', body: text };
  } finally {
    clearTimeout(timer);
  }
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
  return stripTags(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/^ver\s+/i, '')
    .replace(/^pel[ií]cula\s+/i, '')
    .replace(/\s*[-–|]\s*(?:pelis\w*|cine\w*|lamovie|pelisgo|pelispedia|online)\b.*$/i, '')
    .replace(/\s+online\s*(?:gratis|hd|completo|latino|castellano)?\b.*$/i, '')
    .replace(/\s*\(\s*((?:19|20)\d{2})\s*\)\s*$/, '')
    .trim();
}

function yearOf(text) {
  const m = /\b((?:19|20)\d{2})\b/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

function titleFromHtml(html) {
  const h1 = /(<h1[^>]*>[\s\S]{0,240}?<\/h1>)/i.exec(String(html || ''));
  return cleanTitle(metaContent(html, 'og:title') || (h1 ? h1[1] : ''));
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

/** Título aproximado a partir de la URL (`/pelicula-12/animales/` -> Animales). */
function titleFromSlug(url) {
  const parts = String(url || '').split('?')[0].split('#')[0]
    .split('/').filter(Boolean);
  const last = parts[parts.length - 1] || '';
  const prev = parts[parts.length - 2] || '';
  const raw = /^\d+$/.test(last) || last.length < 3 ? prev : last;
  const words = decodeURIComponent(raw)
    .replace(/-(?:\d{4}|\d{5,})$/g, '')
    .replace(/^\d+-/, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return cleanTitle(words.replace(/(^|\s)(\p{L})/gu, (m, sp, ch) => sp + ch.toUpperCase()));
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

// ---------------------------------------------------------------------------
// PelisForte (Torofilm + mp4.nu → Byse)
// ---------------------------------------------------------------------------

const PF_FICHA = /\/(?:pelicula|serie)\/[a-z0-9-]{4,}/i;

function pfParseSearch(html, base) {
  return cardsFrom(html, base, PF_FICHA).slice(0, 14).map((c) => ({
    ...c,
    slug: c.url.replace(base, '').replace(/^\/+/, '').replace(/\/+$/, ''),
    kind: /\/serie\//i.test(c.url) ? 'series' : 'movie',
    ref: `movie:${c.url.replace(base, '').replace(/^\/+/, '').replace(/\/+$/, '')}`,
  }));
}

function pfParseDetail(html, base) {
  const s = String(html || '');
  return {
    title: titleFromHtml(s),
    poster: absoluteUrl(metaContent(s, 'og:image'), base),
    description: metaContent(s, 'og:description') || metaContent(s, 'description'),
    year: yearOf(metaContent(s, 'og:title')),
    iframes: iframesOf(s, base),
    hashes: [...new Set(
      [...s.matchAll(/mp4\.nu\/\?h=([A-Za-z0-9+/=_-]{16,})/gi)].map((m) => decodeHtml(m[1])),
    )],
  };
}

async function pfSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return pfParseSearch(page.body, b);
}

const pathOf = (ref) => String(ref || '').replace(/^(?:movie|series):/i, '').replace(/^\/+/, '');

async function pfMeta(site, ref) {
  const b = site.base();
  const url = /^https?:/i.test(ref) ? ref : `${b}/${pathOf(ref)}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const d = pfParseDetail(page.body, b);
  if (!d.title) throw new Error(`PelisForte: ficha no encontrada (${ref})`);
  return {
    title: d.title,
    poster: d.poster,
    description: d.description,
    year: d.year,
    kind: /\/serie\//i.test(url) ? 'series' : 'movie',
    url,
    hashes: d.hashes,
    iframes: d.iframes,
  };
}

/** `mp4.nu/?h=<hash>` -> `r.php?h=` -> 302 al frontend Byse. */
async function pfResolveHash(hash) {
  try {
    const r = await hop(`https://mp4.nu/r.php?h=${encodeURIComponent(hash)}`, {
      referer: 'https://mp4.nu/', timeoutMs: 12000,
    });
    if (r.location) return absoluteUrl(r.location, 'https://mp4.nu/');
    const m = /https?:\/\/[^"'\s\\]{10,200}/.exec(r.body || '');
    return m ? m[0] : '';
  } catch (e) {
    log('PelisForte', 'mp4.nu:', e.message);
    return '';
  }
}

async function pfStreams(site, ref, want, opts = {}) {
  const meta = await pfMeta(site, ref);
  const diag = { site: site.key, page: meta.url, hashes: meta.hashes.length, embeds: 0 };
  const embeds = [];
  for (const hash of meta.hashes.slice(0, 4)) {
    // eslint-disable-next-line no-await-in-loop
    const url = await pfResolveHash(hash);
    if (url) embeds.push({ url, server: prettyServer(hostOf(url)) });
  }
  for (const f of meta.iframes) {
    if (!/mp4\.nu/i.test(f.url)) embeds.push(f);
  }
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = 'la ficha no publica reproductores';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 6), {
    referer: meta.url, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag);
}

// ---------------------------------------------------------------------------
// CineHDPlus (RevoMovies + cadena cifrada)
// ---------------------------------------------------------------------------

const CH_FICHA = /\/(?:pelicula|serie)-\d+\/[a-z0-9-]+\/?/i;
const CH_API = 'https://api.cinehdplus.org/ir/';

function chParseSearch(html, base) {
  return cardsFrom(html, base, CH_FICHA).slice(0, 14).map((c) => {
    const slug = c.url.replace(base, '').replace(/^\/+/, '').replace(/\/+$/, '');
    const kind = /\/serie-/i.test(c.url) ? 'series' : 'movie';
    return { ...c, slug, kind, ref: `${kind}:${slug}` };
  });
}

function chParseServers(html, base) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<button\b([^>]*data-url\s*=\s*["'][^"']*player\.php[^"']*["'][^>]*)>/gi;
  let m;
  while ((m = re.exec(s))) {
    const attrs = m[1];
    const u = /data-url\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const url = u && absoluteUrl(decodeHtml(u[1]), base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const dom = /data-domain\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const lang = /data-lang\s*=\s*["']([^"']*)["']/i.exec(attrs);
    out.push({ url, server: dom ? dom[1] : prettyServer(hostOf(url)), lang: lang ? lang[1] : '' });
  }
  return out;
}

function chParseDetail(html, base) {
  const s = String(html || '');
  return {
    title: titleFromHtml(s),
    poster: absoluteUrl(metaContent(s, 'og:image'), base),
    description: metaContent(s, 'og:description') || metaContent(s, 'description'),
    year: yearOf(metaContent(s, 'og:title')),
    servers: chParseServers(s, base),
  };
}

/** ROT13 (VOE/CineHDPlus codifican así el destino). */
function rot13(s) {
  return String(s || '').replace(/[a-z]/gi, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

/** El último salto esconde la URL en base64 o base64+ROT13. */
function chDecodeTarget(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const variants = [];
  const b64 = (() => {
    try {
      return Buffer.from(raw, 'base64').toString('utf8');
    } catch (_) {
      return '';
    }
  })();
  if (b64) {
    variants.push(b64, rot13(b64));
  }
  variants.push(rot13(raw), raw);
  for (const v of variants) {
    const t = v.trim();
    if (/^https?:\/\//i.test(t)) return t;
    if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(t)) return `https://${t}`;
  }
  return '';
}

const RE_FORM = /<form\b[^>]*action\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/form>/i;
const RE_FIELD = /<input\b[^>]*name\s*=\s*["']([^"']+)["'][^>]*value\s*=\s*["']([^"']*)["'][^>]*>/gi;

function formOf(html) {
  const m = RE_FORM.exec(String(html || ''));
  if (!m) return null;
  const fields = {};
  let f;
  RE_FIELD.lastIndex = 0;
  while ((f = RE_FIELD.exec(m[2]))) fields[f[1]] = decodeHtml(f[2]);
  return { action: decodeHtml(m[1]), fields };
}

/**
 * Cadena del player de CineHDPlus:
 *   player.php?h=… → goto.php?h=… → POST rd.php → go_ddh.php?h=…
 *   → POST redir_ddh.php → formulario con `vid` cifrado → embed real.
 */
async function chChain(serverUrl) {
  const referer = serverUrl;
  let r = await hop(serverUrl, { referer, timeoutMs: 12000 });
  const goto = /(?:src|href)\s*=\s*["']([^"']*goto\.php\?h=[^"']+)["']/i.exec(r.body || '');
  if (!goto) return '';
  let pageUrl = absoluteUrl(goto[1], CH_API);

  r = await hop(pageUrl, { referer, timeoutMs: 12000 });
  let form = formOf(r.body);
  if (!form || !form.fields.url) return '';
  r = await hop(absoluteUrl(form.action, CH_API), {
    referer: pageUrl, timeoutMs: 12000, form: { url: form.fields.url },
  });
  if (!r.location) return '';
  pageUrl = absoluteUrl(r.location, CH_API);

  r = await hop(pageUrl, { referer: absoluteUrl(form.action, CH_API), timeoutMs: 12000 });
  form = formOf(r.body);
  if (!form || !form.fields.url) return '';
  r = await hop(absoluteUrl(form.action, CH_API), {
    referer: pageUrl,
    timeoutMs: 12000,
    form: { ...form.fields, dl: '0' },
  });
  if (r.location) return absoluteUrl(r.location, CH_API);

  // Último paso: formulario hacia el host final con `vid` cifrado.
  const last = formOf(r.body);
  if (!last) return '';
  const target = chDecodeTarget(last.fields.vid);
  if (target) return target;
  const post = await hop(last.action, {
    referer: pageUrl, timeoutMs: 12000, form: last.fields,
  });
  return post.location ? absoluteUrl(post.location, last.action) : '';
}

async function chSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return chParseSearch(page.body, b);
}

async function chMeta(site, ref) {
  const b = site.base();
  const url = /^https?:/i.test(ref) ? ref : `${b}/${pathOf(ref)}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const d = chParseDetail(page.body, b);
  if (!d.title) throw new Error(`CineHDPlus: ficha no encontrada (${ref})`);
  return { ...d, kind: /\/serie-/i.test(url) ? 'series' : 'movie', url };
}

async function chStreams(site, ref, want, opts = {}) {
  const meta = await chMeta(site, ref);
  const diag = { site: site.key, page: meta.url, servers: meta.servers.length, embeds: 0 };
  const embeds = [];
  for (const srv of meta.servers.slice(0, 3)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const url = await chChain(srv.url);
      if (url) embeds.push({ url, server: srv.server, lang: srv.lang });
    } catch (e) {
      log('CineHDPlus', `${srv.server}:`, e.message);
    }
  }
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = 'la cadena cifrada del player no devolvió embed';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds, {
    referer: meta.url, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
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
    seasons: item.number_of_seasons || 0,
  };
}

/** Episodios de una temporada: {season, episode, playerUrl, title}. */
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

/** Episodios de una temporada (LaMovie). */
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
// PelisGO / PelisPedia (hoy inaccesibles desde servidores)
// ---------------------------------------------------------------------------

const PG_FICHA = /\/(?:movies|series|pelicula|serie)\/[a-z0-9-]{3,}/i;

function pgParseSearch(html, base) {
  return cardsFrom(html, base, PG_FICHA).slice(0, 14).map((c) => {
    const slug = c.url.replace(base, '').replace(/^\/+/, '').replace(/\/+$/, '');
    const kind = /\/(?:series|serie)\//i.test(c.url) ? 'series' : 'movie';
    return { ...c, slug, kind, ref: `${kind}:${slug}` };
  });
}

async function pgSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 12000 });
  return pgParseSearch(page.body, b);
}

async function pgMeta(site, ref) {
  const b = site.base();
  const url = /^https?:/i.test(ref) ? ref : `${b}/${pathOf(ref)}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 15000 });
  return {
    title: titleFromHtml(page.body),
    poster: absoluteUrl(metaContent(page.body, 'og:image'), b),
    description: metaContent(page.body, 'og:description') || metaContent(page.body, 'description'),
    year: yearOf(metaContent(page.body, 'og:title')),
    kind: /\/(?:series|serie)\//i.test(url) ? 'series' : 'movie',
    url,
  };
}

async function pgStreams(site, ref, want, opts = {}) {
  const meta = await pgMeta(site, ref);
  const diag = { site: site.key, page: meta.url };
  const page = await read(site, meta.url, 'content', { referer: `${site.base()}/`, timeoutMs: 15000 });
  const embeds = iframesOf(page.body, page.url);
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = 'la web monta los servidores por JavaScript (sin embeds en el HTML)';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 4), {
    referer: page.url, concurrency: 3, budgetMs: 18000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag);
}

// ---------------------------------------------------------------------------
// Interfaz de fuente
// ---------------------------------------------------------------------------

const IMPL = {
  pf: { search: pfSearch, meta: pfMeta, streams: pfStreams },
  ch: { search: chSearch, meta: chMeta, streams: chStreams },
  pj: { search: pjSearch, meta: pjMeta, streams: pjStreams },
  lm: { search: lmSearch, meta: lmMeta, streams: lmStreams },
  pg: { search: pgSearch, meta: pgMeta, streams: pgStreams },
  pp: { search: pgSearch, meta: pgMeta, streams: pgStreams },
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
  titleFromSlug,
  iframesOf,
  formOf,
  rot13,
  chDecodeTarget,
  pfParseSearch,
  pfParseDetail,
  pfResolveHash,
  chParseSearch,
  chParseServers,
  chParseDetail,
  pjParseSearch,
  pjHit,
  lmParseSearch,
  lmHit,
  pgParseSearch,
  finish,
};
