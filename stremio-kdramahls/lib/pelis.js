'use strict';

/**
 * Fuentes de películas y series en español (seis webs)
 *
 *   pf  PelisForte    https://www2.pelisforte.se  WordPress + tema Torofilm.
 *                                                 Buscador `/?s=`, ficha
 *                                                 `/pelicula/<slug>-<id>`, y el
 *                                                 reproductor en un `<iframe>`
 *                                                 de `mp4.nu/?h=<base64>` que
 *                                                 redirige (`r.php`) a
 *                                                 byseraguci u okhd.
 *   ch  CineHDPlus    https://cinehdplus.org      WordPress + tema RevoMovies.
 *                                                 Buscador `/?s=`, ficha
 *                                                 `/pelicula-<id>/<slug>/` y
 *                                                 pestañas con `data-url` a
 *                                                 `api.cinehdplus.org/ir/…`
 *                                                 (cadena player → goto → rd →
 *                                                 go_ddh → redir_ddh → embed).
 *   pj  PelisJuanita  https://pelisjuanita.org    API REST propia
 *                                                 `/api/rest/v1/…` + player
 *                                                 `videoapp.mov/e/<kind>/<id>`.
 *   lm  LaMovie       https://lamovie.org         WordPress + SPA React con
 *                                                 API `wp-api/v1`
 *                                                 (`/search`, `/player`).
 *   pg  PelisGO       https://pelisgo.online      Next.js **detrás de Cloudflare**
 *                                                 (hoy responde «Just a moment…»
 *                                                 a las IP de servidor).
 *   pp  PelisPedia    https://pelispedia.mov      Hoy devuelve 504/timeout.
 *
 * Las seis sirven películas y series. Las que no responden se marcan con un
 * cortacircuitos para no castigar cada petición del addon.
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
  },
  {
    key: 'lm',
    label: 'LaMovie',
    base: () => env('LAMOVIE_BASE', 'https://lamovie.org'),
    searchPath: (q) => `/wp-api/v1/search?q=${encodeURIComponent(q)}`,
    movies: true,
    episodes: true,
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

const ENABLED = process.env.PELIS_SITES
  ? String(process.env.PELIS_SITES).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  : SITES.map((s) => s.key);
const ACTIVE_SITES = SITES.filter((s) => ENABLED.includes(s.key));

function siteOf(key) {
  return SITES.find((s) => s.key === key) || SITES[0];
}

// ---------------------------------------------------------------------------
// Red y cortacircuitos
// ---------------------------------------------------------------------------

const BREAKER_MS = Number(process.env.PELIS_BREAKER_MS || 10 * 60 * 1000);
const breakers = new Map();
const READERS_FORCED = process.env.PELIS_READERS === '1';

function breakerOpen(site, scope) {
  const b = breakers.get(`${site.key}:${scope}`);
  return !!(b && b.until > Date.now());
}

function tripBreaker(site, scope, why) {
  breakers.set(`${site.key}:${scope}`, { until: Date.now() + BREAKER_MS, why });
  log(site.label, `en pausa ${Math.round(BREAKER_MS / 1000)}s:`, why);
}

function resetBreakers() {
  breakers.clear();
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
    + `Suele ser Cloudflare o el sitio caído: prueba PELIS_UA/PELIS_COOKIE de un navegador `
    + `validado o PELIS_READERS=1.`
  );
  err.challenge = true;
  err.status = (e && e.status) || 0;
  return err;
}

async function fetchPage(site, url, opts = {}) {
  const { referer = `${site.base()}/`, timeoutMs = 12000, headers = {} } = opts;
  const h = { ...headers };
  const ua = String(process.env.PELIS_UA || '').trim();
  const cookie = String(process.env.PELIS_COOKIE || '').trim();
  if (ua) h['User-Agent'] = ua;
  if (cookie) h.Cookie = cookie;

  if (READERS_FORCED) return getPageFallback(url, { referer, timeoutMs, headers: h });
  try {
    return await getPage(url, { referer, timeoutMs, headers: h });
  } catch (e) {
    if (isChallengeError(e)) throw e;
    return getPageFallback(url, { referer, timeoutMs, headers: h });
  }
}

async function read(site, url, scope, opts = {}) {
  if (breakerOpen(site, scope)) {
    const e = new Error(`${site.label}: en pausa tras un fallo`); 
    e.challenge = true;
    throw e;
  }
  try {
    return await fetchPage(site, url, opts);
  } catch (e) {
    if (isChallengeError(e)) {
      tripBreaker(site, scope, e.message);
      throw challengeError(site, e);
    }
    throw e;
  }
}

/** GET de texto sin pasar por `getPage` (que descarta octet-stream y .m3u8). */
async function rawText(url, opts = {}) {
  const { referer = '', timeoutMs = 12000, headers = {} } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const h = { 'User-Agent': DESKTOP_UA, Accept: '*/*', ...headers };
    if (referer) h.Referer = referer;
    const res = await fetch(url, { headers: h, signal: ctrl.signal, redirect: 'follow' });
    const body = await res.text();
    return { status: res.status, url: res.url || url, body };
  } finally {
    clearTimeout(timer);
  }
}

/** GET que devuelve además la Location de un 302 (sin seguirla). */
async function rawHop(url, opts = {}) {
  const { referer = '', timeoutMs = 12000, headers = {}, method = 'GET', form = null } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const h = { 'User-Agent': DESKTOP_UA, Accept: '*/*', ...headers };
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
    const location = res.headers.get('location') || '';
    let text = '';
    try {
      text = await res.text();
    } catch (_) {}
    return { status: res.status, url: res.url || url, location, body: text };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);

function metaContent(html, prop) {
  const s = String(html || '');
  const a = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${prop}["'][^>]*\\bcontent\\s*=\\s*["']([^"']*)["']`, 'i');
  const b = new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${prop}["']`, 'i');
  return decodeHtml(((a.exec(s) || b.exec(s) || [])[1] || '')).trim();
}

function cleanTitle(raw) {
  return stripTags(raw || '')
    .replace(/^ver\s+/i, '')
    .replace(/\s*\|\s*[^|]*$/, '')
    .replace(/\s*[-–]\s*(?:pelis\w*|cine\w*|lamovie|pelisgo|pelispedia)\s*$/i, '')
    .replace(/\s+online\s*(gratis|hd|completo)?\b.*$/i, '')
    .replace(/\s*\(\s*\d{4}\s*\)\s*$/, '')
    .trim();
}

function yearOf(text) {
  const m = /\b((?:19|20)\d{2})\b/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

function titleFromHtml(html) {
  return cleanTitle(metaContent(html, 'og:title') || (/(<h1[^>]*>[\s\S]{0,200}?<\/h1>)/i.exec(html) || [''])[0]);
}

const AD_HOSTS = /(youtube\.com|youtu\.be|googletagmanager|google-analytics|doubleclick|facebook\.com\/plugins|disqus|adsbygoogle)/i;

function iframesOf(html, base) {
  const out = [];
  const seen = new Set();
  for (const m of String(html || '').matchAll(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    const url = absoluteUrl(decodeHtml(m[1]), base);
    if (!url || AD_HOSTS.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, server: prettyServer(hostOf(url)), lang: '' });
  }
  return out;
}

/** Recolecta anclas de fichas (`/pelicula/...`) con su imagen y texto. */
function cardsFrom(html, base, patterns) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,600}?)<\/a>/gi;
  let m;
  while ((m = re.exec(src))) {
    const href = decodeHtml(m[1]);
    if (!patterns.some((p) => p.test(href))) continue;
    const url = absoluteUrl(href, base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const inner = m[2];
    const img = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(inner);
    const title = cleanTitle(metaContent(inner, 'alt') || stripTags(inner).split('\n')[0] || '');
    if (!title) continue;
    out.push({
      title,
      url,
      poster: img ? absoluteUrl(decodeHtml(img[1]), base) : undefined,
      year: yearOf(stripTags(inner)),
    });
  }
  return out;
}

function finish(site, list, want, diag, opts = {}) {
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
// PelisForte (Torofilm + mp4.nu)
// ---------------------------------------------------------------------------

const PF_FICHA = /\/(pelicula|serie)\/[a-z0-9-]{4,}/i;

function pfParseSearch(html, base) {
  return cardsFrom(html, base, [PF_FICHA]).slice(0, 14).map((c) => ({
    ...c,
    kind: /\/serie\//i.test(c.url) ? 'series' : 'movie',
    slug: c.url.replace(base, '').replace(/^\/+/, '').replace(/\/+$/, ''),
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
  };
}

async function pfSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return pfParseSearch(page.body, b);
}

async function pfMeta(site, ref) {
  const b = site.base();
  const url = ref.startsWith('http') ? ref : `${b}/${String(ref).replace(/^\/+/, '')}`;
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
  };
}

/** `mp4.nu/?h=<base64>` -> `r.php` -> 302 al player final (byse/okhd). */
async function pfResolvePlay(pageUrl) {
  const embeds = [];
  const m = /^https?:\/\/([^/]+)\/\?h=(.+)$/i.exec(pageUrl);
  if (!m) return embeds;
  const host = m[1];
  const hash = m[2];
  try {
    const hop = await rawHop(`https://${host}/r.php?h=${encodeURIComponent(hash)}`, {
      referer: `https://${host}/`,
      timeoutMs: 12000,
    });
    const final = hop.location ? absoluteUrl(hop.location, `https://${host}/`) : '';
    if (final) embeds.push({ url: final, server: prettyServer(hostOf(final)) });
    // Algunos r.php devuelven HTML con el mismo `h` en un <a>/<script>.
    if (!final) {
      for (const u of String(hop.body || '').matchAll(/https?:\/\/[^"'\s\\]{10,200}/g)) {
        const url = u[0];
        if (/\.(mp4|m3u8)(\?|$)/i.test(url) || /byseraguci|okhd|filemoon|vidhide/i.test(url)) {
          embeds.push({ url, server: prettyServer(hostOf(url)) });
        }
      }
    }
  } catch (e) {
    log('PelisForte', 'mp4.nu:', e.message);
  }
  return embeds;
}

async function pfStreams(site, ref, want, opts = {}) {
  const meta = await pfMeta(site, ref);
  const diag = { site: site.key, page: meta.url, episodes: null };
  const page = await read(site, meta.url, 'content', { referer: `${site.base()}/`, timeoutMs: 20000 });
  const frames = iframesOf(page.body, page.url);
  diag.embeds = frames.length;
  const embeds = [];
  for (const f of frames.slice(0, 4)) {
    if (/mp4\.nu\//i.test(f.url)) {
      // eslint-disable-next-line no-await-in-loop
      embeds.push(...(await pfResolvePlay(f.url)));
    } else {
      embeds.push(f);
    }
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 6), {
    referer: page.url, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag, opts);
}

// ---------------------------------------------------------------------------
// CineHDPlus (RevoMovies)
// ---------------------------------------------------------------------------

const CH_FICHA = /\/(pelicula|serie)-\d+\/[a-z0-9-]+\/?/i;

function chParseSearch(html, base) {
  return cardsFrom(html, base, [CH_FICHA]).slice(0, 14).map((c) => ({
    ...c,
    kind: /\/serie-/i.test(c.url) ? 'series' : 'movie',
    slug: c.url.replace(base, '').replace(/^\/+/, '').replace(/\/+$/, ''),
  }));
}

function chParseServers(html, base) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /data-url="([^"]+)"[^>]*?(?:data-domain="([^"]*)")?[^>]*?(?:data-lang="([^"]*)")?/gi;
  let m;
  while ((m = re.exec(s))) {
    const url = absoluteUrl(decodeHtml(m[1]), base);
    if (!url || !/\/ir\/player\.php\?h=/i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, domain: decodeHtml(m[2] || ''), lang: decodeHtml(m[3] || '') });
  }
  return out.slice(0, 6);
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

async function chSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return chParseSearch(page.body, b);
}

async function chMeta(site, ref) {
  const b = site.base();
  const url = ref.startsWith('http') ? ref : `${b}/${String(ref).replace(/^\/+/, '')}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const d = chParseDetail(page.body, b);
  if (!d.title) throw new Error(`CineHDPlus: ficha no encontrada (${ref})`);
  return { ...d, kind: /\/serie-/i.test(url) ? 'series' : 'movie', url };
}

/**
 * Cadena del player de CineHDPlus:
 *   player.php?h=… -> goto.php?h=… -> POST rd.php -> go_ddh.php?h=…
 *   -> POST redir_ddh.php -> 302 al embed real.
 */
async function chChain(server) {
  const base = 'https://api.cinehdplus.org/ir/';
  let hop = await rawHop(server.url, { referer: server.url, timeoutMs: 12000 });
  const goto = /(?:src|href)="(goto\.php\?h=[^"]+)"/i.exec(hop.body || '');
  if (!goto) return '';
  let pageUrl = base + decodeHtml(goto[1]).replace(/&amp;/g, '&');
  hop = await rawHop(pageUrl, { referer: server.url, timeoutMs: 12000 });
  let form = /<form action="([^"]+)"[^>]*>[\s\S]*?name="url" value="([^"]+)"/i.exec(hop.body || '');
  if (!form) return '';
  let next = base + form[1];
  hop = await rawHop(next, {
    referer: pageUrl, timeoutMs: 12000, form: { url: decodeHtml(form[2]) },
  });
  if (!hop.location) return '';
  pageUrl = absoluteUrl(hop.location, base);
  hop = await rawHop(pageUrl, { referer: next, timeoutMs: 12000 });
  form = /<form action="([^"]+)"[^>]*>[\s\S]*?name="url" value="([^"]+)"/i.exec(hop.body || '');
  if (!form) return '';
  next = base + form[1];
  hop = await rawHop(next, {
    referer: pageUrl, timeoutMs: 12000, form: { url: decodeHtml(form[2]), dl: '0' },
  });
  return hop.location ? absoluteUrl(hop.location, base) : '';
}

async function chStreams(site, ref, want, opts = {}) {
  const meta = await chMeta(site, ref);
  const diag = { site: site.key, page: meta.url, servers: meta.servers.length, embeds: 0 };
  const embeds = [];
  for (const server of meta.servers.slice(0, 3)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const url = await chChain(server);
      if (url) embeds.push({ url, server: prettyServer(hostOf(url)) || server.domain });
    } catch (e) {
      log('CineHDPlus', `cadena ${server.domain}:`, e.message);
    }
  }
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = 'la cadena de cifrado del player no devolvió un embed';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds, {
    referer: 'https://api.cinehdplus.org/', concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag, opts);
}

// ---------------------------------------------------------------------------
// PelisJuanita (API REST propia)
// ---------------------------------------------------------------------------

function pjPoster(item) {
  const p = (item && (item.poster_path || item.poster)) || '';
  if (!p) return undefined;
  return /^https?:\/\//i.test(p) ? p : `https://image.tmdb.org/t/p/w500${p}`;
}

function pjHit(item) {
  const kind = (item.kind === 'serie' || item.kind === 'series' || item.type === 'series') ? 'series' : 'movie';
  return {
    title: cleanTitle(item.title || item.name || ''),
    year: Number(item.year) || yearOf(item.release_date || item.first_air_date),
    poster: pjPoster(item),
    slug: item.slug,
    kind,
    ref: `${kind}:${item.slug}`,
  };
}

function pjParseSearch(json) {
  const items = (json && (json.items || (json.data && json.data.items))) || [];
  return items.map(pjHit).filter((x) => x.slug && x.title).slice(0, 14);
}

async function pjSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', {
    referer: `${b}/`, timeoutMs: 15000, headers: { Accept: 'application/json' },
  });
  let json = null;
  try {
    json = JSON.parse(page.body);
  } catch (_) {
    throw new Error('PelisJuanita: respuesta no JSON');
  }
  return pjParseSearch(json);
}

async function pjMeta(site, ref) {
  const b = site.base();
  const [kind, ...rest] = String(ref || '').split(':');
  const slug = rest.join(':') || kind;
  const isSeries = kind === 'series';
  const path = `/api/rest/v1/content/${isSeries ? 'series' : 'movie'}/${encodeURIComponent(slug)}`;
  const page = await read(site, `${b}${path}`, 'content', {
    referer: `${b}/`, timeoutMs: 20000, headers: { Accept: 'application/json' },
  });
  let json = null;
  try {
    json = JSON.parse(page.body);
  } catch (_) {
    throw new Error('PelisJuanita: ficha no JSON');
  }
  const item = json.item || json;
  if (!item || !item.title) throw new Error(`PelisJuanita: ficha no encontrada (${slug})`);
  const meta = {
    title: cleanTitle(item.title),
    poster: pjPoster(item),
    background: item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : undefined,
    description: stripTags(item.overview || ''),
    year: Number(item.year) || yearOf(item.release_date || item.first_air_date),
    kind: isSeries ? 'series' : 'movie',
    playerUrl: item.player_url || '',
    itemId: item.catalog_item_id,
    seasons: item.number_of_seasons || 0,
    episodes: [],
    url: `${b}${isSeries ? '/serie/' : '/pelicula/'}${slug}`,
  };
  if (isSeries && item.catalog_item_id) {
    meta.episodes = await pjEpisodes(site, item.catalog_item_id);
  }
  return meta;
}

async function pjEpisodes(site, itemId) {
  const b = site.base();
  const out = [];
  for (let page = 1; page <= 3; page++) {
    // eslint-disable-next-line no-await-in-loop
    const res = await read(site, `${b}/api/rest/v1/episodes?item_id=${itemId}&season=1&limit=60&page=${page}`, 'content', {
      referer: `${b}/`, timeoutMs: 15000, headers: { Accept: 'application/json' },
    }).catch(() => null);
    if (!res) break;
    let json = null;
    try {
      json = JSON.parse(res.body);
    } catch (_) {
      break;
    }
    const eps = json.episodes || [];
    for (const e of eps) {
      out.push({
        season: Number(e.season) || 1,
        episode: Number(e.episode) || out.length + 1,
        playerUrl: e.player_url || '',
      });
    }
    if (!eps.length || !(json.cursor && /p\d+/.test(json.cursor))) break;
  }
  return out;
}

async function pjStreams(site, ref, want, opts = {}) {
  const meta = await pjMeta(site, ref);
  const diag = { site: site.key, page: meta.url, player: meta.playerUrl || '' };
  let playerUrl = meta.playerUrl;
  if (!want.movie && meta.episodes.length) {
    const hit = meta.episodes.find((e) => Number(e.season) === Number(want.season) && Number(e.episode) === Number(want.episode))
      || meta.episodes.find((e) => Number(e.episode) === Number(want.episode));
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
    // A veces el player devuelve el embed como redirección directa.
    const media = collectM3u8(page.body, page.url);
    if (media.length) {
      return finish(site, media.map((u) => ({ url: u, quality: qualityFromUrl(u), server: prettyServer(hostOf(u)) })), want, diag, opts);
    }
    diag.reason = 'el player no incrusta reproductores';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 4), {
    referer: playerUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag, opts);
}

// ---------------------------------------------------------------------------
// LaMovie (SPA + wp-api)
// ---------------------------------------------------------------------------

function lmHit(post) {
  const type = String(post.type || '').toLowerCase();
  const kind = type === 'series' || type === 'serie' ? 'series' : 'movie';
  return {
    title: cleanTitle(post.title || ''),
    year: yearOf(post.release_date) || yearOf(post.title),
    poster: post.images && post.images.poster ? absoluteUrl(post.images.poster, 'https://lamovie.org') : undefined,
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
  const kind = parts[0] === 'series' ? 'series' : 'movie';
  return { kind, id: parts[1] || '', slug: parts.slice(2).join(':') || '' };
}

async function lmMeta(site, ref) {
  const b = site.base();
  const { kind, id, slug } = lmRefParts(ref);
  const url = `${b}/${kind === 'series' ? 'series' : 'movies'}/${slug}/`;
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

/** `/wp-api/v1/player?_id=` -> embeds de la propia web. */
async function lmPlayer(site, id) {
  const b = site.base();
  const page = await read(site, `${b}/wp-api/v1/player?_id=${encodeURIComponent(id)}`, 'content', {
    referer: `${b}/`, timeoutMs: 15000, headers: { Accept: 'application/json' },
  });
  let json = null;
  try {
    json = JSON.parse(page.body);
  } catch (_) {
    return [];
  }
  const data = json.data || json;
  const list = (data && data.embeds) || [];
  return list
    .map((e) => ({
      url: absoluteUrl(e.url, b),
      server: e.server || prettyServer(hostOf(e.url || '')),
      lang: e.lang || '',
      quality: e.quality || '',
    }))
    .filter((e) => e.url);
}

async function lmStreams(site, ref, want, opts = {}) {
  const meta = await lmMeta(site, ref);
  const diag = { site: site.key, page: meta.url };
  let embeds = [];
  if (meta.kind === 'series') {
    const b = site.base();
    const res = await read(site, `${b}/wp-api/v1/single/episodes/list?_id=${encodeURIComponent(meta.id)}&season=${want.season}&page=1&postsPerPage=60`, 'content', {
      referer: meta.url, timeoutMs: 15000, headers: { Accept: 'application/json' },
    }).catch(() => null);
    if (res) {
      try {
        const json = JSON.parse(res.body);
        const posts = (json.data && json.data.posts) || [];
        const hit = posts.find((p) => Number(p.episode || p.number) === Number(want.episode));
        if (hit && hit._id) embeds = await lmPlayer(site, hit._id);
        else diag.reason = `episodio T${want.season}E${want.episode} sin ficha`;
      } catch (e) {
        diag.reason = `lista de episodios ilegible (${e.message})`;
      }
    }
  } else {
    embeds = await lmPlayer(site, meta.id);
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
  return finish(site, resolved || [], want, diag, opts);
}

// ---------------------------------------------------------------------------
// PelisGO / PelisPedia (hoy inaccesibles desde servidores)
// ---------------------------------------------------------------------------

const PG_FICHA = /\/(movies|series|pelicula|serie)\/[a-z0-9-]{3,}/i;

function pgParseSearch(html, base) {
  return cardsFrom(html, base, [PG_FICHA]).slice(0, 14).map((c) => ({
    ...c,
    kind: /\/(series|serie)\//i.test(c.url) ? 'series' : 'movie',
    slug: c.url.replace(base, '').replace(/^\/+/, '').replace(/\/+$/, ''),
  }));
}

async function pgSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return pgParseSearch(page.body, b);
}

async function pgMeta(site, ref) {
  const b = site.base();
  const url = ref.startsWith('http') ? ref : `${b}/${String(ref).replace(/^\/+/, '')}`;
  const page = await read(site, url, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  return {
    title: titleFromHtml(page.body),
    poster: absoluteUrl(metaContent(page.body, 'og:image'), b),
    description: metaContent(page.body, 'og:description') || metaContent(page.body, 'description'),
    year: yearOf(metaContent(page.body, 'og:title')),
    kind: /\/(series|serie)\//i.test(url) ? 'series' : 'movie',
    url,
  };
}

async function pgStreams(site, ref, want, opts = {}) {
  const meta = await pgMeta(site, ref);
  const diag = { site: site.key, page: meta.url };
  const page = await read(site, meta.url, 'content', { referer: `${site.base()}/`, timeoutMs: 20000 });
  const embeds = iframesOf(page.body, page.url);
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = 'la web carga los servidores por JavaScript (sin embeds en el HTML)';
    return tagDiag([], diag);
  }
  const resolved = await resolveEmbedList(embeds.slice(0, 4), {
    referer: page.url, concurrency: 3, budgetMs: 20000, probe: !!opts.probe,
  });
  if (resolved && resolved.diag) diag.resolve = resolved.diag;
  return finish(site, resolved || [], want, diag, opts);
}

// ---------------------------------------------------------------------------
// Interfaz de fuente
// ---------------------------------------------------------------------------

function createSource(site) {
  return {
    key: `pv-${site.key}`,
    label: site.label,
    site,
    supportsMovies: true,
    search: (query) => searchShows(site, query),
    getMeta: (ref) => getMeta(site, ref),
    getStreams: (ref, want, opts = {}) => getStreams(site, ref, want, opts),
  };
}

function sourceOf(key) {
  const site = siteOf(key);
  return createSource(site);
}

const IMPL = {
  pf: { search: pfSearch, meta: pfMeta, streams: pfStreams },
  ch: { search: chSearch, meta: chMeta, streams: chStreams },
  pj: { search: pjSearch, meta: pjMeta, streams: pjStreams },
  lm: { search: lmSearch, meta: lmMeta, streams: lmStreams },
  pg: { search: pgSearch, meta: pgMeta, streams: pgStreams },
  pp: { search: pgSearch, meta: pgMeta, streams: pgStreams },
};

async function searchShows(site, query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const impl = IMPL[site.key];
  if (!impl) return [];
  return searchCache.getOrSet(`pv:search:${site.key}:${q.toLowerCase()}`, () => impl.search(site, q));
}

async function getMeta(site, ref) {
  const impl = IMPL[site.key];
  if (!impl) return null;
  return metaCache.getOrSet(`pv:meta:${site.key}:${ref}`, () => impl.meta(site, ref));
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
  ACTIVE_SITES,
  siteOf,
  createSource,
  sourceOf,
  searchShows,
  getMeta,
  getStreams,
  isChallengeError,
  breakerOpen,
  resetBreakers,
  // parsers y utilidades (tests)
  cleanTitle,
  cardsFrom,
  iframesOf,
  pfParseSearch,
  pfParseDetail,
  pfResolvePlay,
  chParseSearch,
  chParseServers,
  chParseDetail,
  chChain,
  pjParseSearch,
  pjHit,
  lmParseSearch,
  lmHit,
  pgParseSearch,
  finish,
};
