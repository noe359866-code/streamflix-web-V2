'use strict';

/**
 * Fuentes de animación clásica (latino)
 *
 *   lc  LACartoons   https://www.lacartoons.com   Rails. Buscador `/?Titulo=`,
 *                                                 ficha `/serie/<id>`, capítulos
 *                                                 `/serie/capitulo/<n>?t=<temporada>`
 *                                                 con el player en un `<iframe>`
 *                                                 (ok.ru).
 *   dm  Danimados    https://danimados.cc         WordPress + tema Dooplay.
 *                                                 Buscador `/?s=`, ficha
 *                                                 `/series/<slug>/`, episodios
 *                                                 `/episodios/<slug>-<S>x<E>/`
 *                                                 con opciones Dooplay
 *                                                 (`doo_player_ajax` -> embed).
 *
 * Las dos son de **series** (temporadas + episodios); sus reproductores
 * terminan en ok.ru, que el resolvedor común convierte a `.m3u8`.
 */

const { getPage, getPageFallback, postForm } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList, collectM3u8 } = require('./resolvers');
const dtp = require('./detodopeliculas');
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
    key: 'lc',
    label: 'LACartoons',
    base: () => env('LACARTOONS_BASE', 'https://www.lacartoons.com'),
    searchPath: (q) => `/?Titulo=${encodeURIComponent(q)}`,
    seriesPath: (ref) => `/serie/${encodeURIComponent(ref)}`,
    episodePath: (ref, season, episode) => `/serie/capitulo/${episode}?t=${season}`,
    movies: false,
  },
  {
    key: 'dm',
    label: 'Danimados',
    base: () => env('DANIMADOS_BASE', 'https://danimados.cc'),
    searchPath: (q) => `/?s=${encodeURIComponent(q)}`,
    seriesPath: (ref) => `/series/${encodeURIComponent(ref)}/`,
    episodePath: (ref, season, episode) => `/episodios/${ref}-${season}x${episode}/`,
    movies: false,
  },
];

const ENABLED = process.env.CARTOONS_SITES
  ? String(process.env.CARTOONS_SITES).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  : SITES.map((s) => s.key);
const ACTIVE_SITES = SITES.filter((s) => ENABLED.includes(s.key));

function siteOf(key) {
  return SITES.find((s) => s.key === key) || SITES[0];
}

// ---------------------------------------------------------------------------
// Red
// ---------------------------------------------------------------------------

const BREAKER_MS = Number(process.env.CARTOONS_BREAKER_MS || 10 * 60 * 1000);
const breakers = new Map();
const READERS_FORCED = process.env.CARTOONS_READERS === '1';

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
  if (e.status === 403 || e.status === 429 || e.status === 503) return true;
  return /cloudflare|just a moment|challenge|captcha|attention required/i
    .test(`${e.message || ''} ${e.snippet || ''}`);
}

function challengeError(site, e) {
  const err = new Error(
    `${site.label} no responde a esta IP (${(e && e.status) || 403}). `
    + 'Suele ser Cloudflare: hace falta IP residencial, CARTOONS_UA/CARTOONS_COOKIE '
    + 'de un navegador validado o CARTOONS_READERS=1.'
  );
  err.challenge = true;
  err.status = (e && e.status) || 403;
  return err;
}

async function fetchPage(site, url, opts = {}) {
  const { referer = `${site.base()}/`, timeoutMs = 12000 } = opts;
  const headers = {};
  const ua = String(process.env.CARTOONS_UA || '').trim();
  const cookie = String(process.env.CARTOONS_COOKIE || '').trim();
  if (ua) headers['User-Agent'] = ua;
  if (cookie) headers.Cookie = cookie;

  if (READERS_FORCED) return getPageFallback(url, { referer, timeoutMs, headers });
  try {
    return await getPage(url, { referer, timeoutMs, headers });
  } catch (e) {
    if (isChallengeError(e)) throw e;
    return getPageFallback(url, { referer, timeoutMs, headers });
  }
}

async function read(site, url, scope, opts = {}) {
  if (breakerOpen(site, scope)) {
    const e = new Error(`${site.label}: en pausa tras un bloqueo`);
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

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const lcEpCache = new Cache(30 * 60 * 1000, 300); // ficha -> "SxE" -> ruta del capítulo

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
    .replace(/\s*[-–]\s*(?:lacartoons|danimados)\s*$/i, '')
    .replace(/\s+(?:online|gratis|hd|completo)\b.*$/i, '')
    .trim();
}

function yearOf(text) {
  const m = /\b((?:19|20)\d{2})\b/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

const AD_HOSTS = /(youtube\.com|youtu\.be|googletagmanager|google-analytics|doubleclick|bancadeltempoidea|atOptions|facebook\.com\/plugins|disqus)/i;

// ---------------------------------------------------------------------------
// LACartoons
// ---------------------------------------------------------------------------

/** Tarjetas del listado/buscador (`/serie/<id>` + `p.nombre-serie`). */
function lcParseSearch(html, base) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*["']([^"']*?\/serie\/(\d+))\/?["'][^>]*>([\s\S]{0,1800}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const id = m[2];
    if (!id || seen.has(id)) continue;
    const inner = m[3];
    const name = stripTags((/<p[^>]*class="[^"]*nombre-serie[^"]*"[^>]*>([\s\S]{0,160}?)<\/p>/i.exec(inner) || [])[1] || '');
    const alt = decodeHtml((/\balt\s*=\s*["']([^"']*)["']/i.exec(inner) || [])[1] || '');
    const img = (/<img\b[^>]*\b(?:data-src|src)\s*=\s*["']([^"']+)["']/i.exec(inner) || [])[1];
    const cat = stripTags((/<span[^>]*class="[^"]*marcador[^"]*"[^>]*>([\s\S]{0,80}?)<\/span>/i.exec(inner) || [])[1] || '');
    const title = name || alt;
    if (!title || title.length < 2) continue;
    seen.add(id);
    out.push({
      slug: id,
      ref: id,
      kind: 'series',
      title,
      name: title,
      year: yearOf(stripTags(inner)),
      poster: img ? absoluteUrl(decodeHtml(img), base) : undefined,
      category: cat || undefined,
      lang: 'Latino',
    });
    if (out.length >= 30) break;
  }
  return out;
}

/**
 * Capítulos de la ficha: `/serie/capitulo/<id>?t=<temporada>`.
 *
 * OJO: `<id>` es **global** en todo el sitio (Dragon Ball Z empieza en 2864),
 * no el número de capítulo. El número real está en la etiqueta
 * `<span>Capitulo N-</span>`; si no aparece se usa el orden dentro de la
 * temporada. Se guarda también el `path` para poder abrir el capítulo.
 */
function lcParseEpisodes(html) {
  const src = String(html || '');
  const rows = [];
  const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*["']([^"']*?\/serie\/capitulo\/(\d+)\?t=(\d+)[^"']*)["'][^>]*>([\s\S]{0,500}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const chapterId = Number(m[2]);
    const season = Number(m[3]);
    if (!chapterId || !season) continue;
    const key = `${m[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const body = m[4];
    const raw = stripTags(body);
    const num = /cap[ií]tulo\s*(\d{1,5})/i.exec(raw);
    const name = raw.replace(/^\s*cap[ií]tulo\s*\d{1,5}\s*[-–:]?\s*/i, '').trim();
    rows.push({
      chapterId,
      season,
      episode: num ? Number(num[1]) : null,
      path: m[1],
      name: name.slice(0, 140),
    });
  }
  // sin etiqueta: el orden de aparición dentro de la temporada
  const counter = new Map();
  for (const r of rows) {
    if (r.episode) continue;
    const n = (counter.get(r.season) || 0) + 1;
    counter.set(r.season, n);
    r.episode = n;
  }
  const out = [];
  const seenSe = new Set();
  for (const r of rows) {
    const key = `${r.season}x${r.episode}`;
    if (seenSe.has(key)) continue;
    seenSe.add(key);
    out.push({ season: r.season, episode: r.episode, name: r.name, path: r.path, chapterId: r.chapterId });
  }
  out.sort((a, b) => (a.season - b.season) || (a.episode - b.episode));
  return out;
}

function lcParseDetail(html, base) {
  const s = String(html || '');
  const title = cleanTitle(metaContent(s, 'og:title'))
    || stripTags((/<h2[^>]*>([\s\S]{0,200}?)<span[^>]*class="[^"]*marcador/i.exec(s) || [])[1] || '')
    || stripTags((/<p[^>]*class="[^"]*nombre-serie[^"]*"[^>]*>([\s\S]{0,160}?)<\/p>/i.exec(s) || [])[1] || '');
  const poster = metaContent(s, 'og:image')
    || (/\/(rails\/active_storage\/[^"'\s]+)/.exec(s) || [])[1];
  const category = stripTags((/<span[^>]*class="[^"]*marcador[^"]*"[^>]*>([\s\S]{0,80}?)<\/span>/i.exec(s) || [])[1] || '');
  const episodes = lcParseEpisodes(s);
  const seasons = [...new Set(episodes.map((e) => e.season))];
  return {
    title,
    description: metaContent(s, 'og:description')
      || stripTags((/<div[^>]*class="[^"]*(?:descripcion|sinopsis)[^"]*"[^>]*>([\s\S]{0,900}?)<\/div>/i.exec(s) || [])[1] || ''),
    poster: poster ? absoluteUrl(decodeHtml(poster), base) : undefined,
    genres: category ? [category] : [],
    year: yearOf(metaContent(s, 'og:title')) || yearOf(stripTags((/<span[^>]*class="[^"]*marcador[^"]*"[^>]*>([\s\S]{0,80}?)<\/span>/i.exec(s) || [])[0] || '')),
    episodes,
    seasons,
    kind: 'series',
  };
}

/** Iframes del capítulo (el player real; se descartan los de publicidad). */
function lcParseEmbeds(html, base) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  for (const m of s.matchAll(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    const url = absoluteUrl(decodeHtml(m[1]), base);
    if (!url || AD_HOSTS.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, server: prettyServer(hostOf(url)), lang: '' });
  }
  return out.slice(0, 8);
}

async function lcSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
  return lcParseSearch(page.body, b).slice(0, 12);
}

async function lcMeta(site, ref) {
  const b = site.base();
  const page = await read(site, `${b}${site.seriesPath(ref)}`, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const d = lcParseDetail(page.body, b);
  if (!d.title) throw new Error(`LACartoons: ficha no encontrada (${ref})`);
  const videos = d.episodes.length ? d.episodes : [];
  return {
    id: `lc:${ref}`,
    name: d.title,
    poster: d.poster,
    background: d.poster,
    description: d.description || 'Sin sinopsis.',
    genres: d.genres,
    releaseInfo: d.year ? String(d.year) : '',
    kind: 'series',
    videos: videos.map((v) => ({
      id: `lc:${ref}:${v.season}:${v.episode}`,
      title: v.name ? `Episodio ${v.episode} · ${v.name}` : `Episodio ${v.episode}`,
      season: v.season,
      episode: v.episode,
    })),
  };
}

/**
 * Ruta real del capítulo. En LACartoons el id de `/serie/capitulo/<id>` es
 * global, así que se resuelve desde la ficha (cacheada); si la ficha falla se
 * cae a la ruta ingenua (equivale al id = número de capítulo).
 */
async function lcEpisodePath(site, ref, season, episode) {
  const key = `lc:path:${ref}`;
  try {
    const map = await lcEpCache.getOrSet(key, async () => {
      const b = site.base();
      const page = await read(site, `${b}${site.seriesPath(ref)}`, 'content', { referer: `${b}/`, timeoutMs: 20000 });
      const eps = lcParseEpisodes(page.body);
      const m = {};
      for (const e of eps) m[`${e.season}x${e.episode}`] = e.path;
      return m;
    });
    const hit = map && map[`${season}x${episode}`];
    if (hit) return hit;
  } catch (e) {
    log(site.label, `ficha ${ref} para el mapa de capítulos:`, e.message);
  }
  return site.episodePath(ref, season, episode);
}

async function lcStreams(site, ref, want, opts = {}) {
  const b = site.base();
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Math.max(1, Number(want.episode) || 1);
  const path = await lcEpisodePath(site, ref, season, episode);
  const url = `${b}${path}`;
  const diag = { site: site.key, page: url, embeds: 0, hls: 0, reason: null };
  const page = await read(site, url, 'content', { referer: `${b}${site.seriesPath(ref)}`, timeoutMs: 15000 });
  const embeds = lcParseEmbeds(page.body, page.url);
  diag.embeds = embeds.length;
  return finishStreams(site, embeds, page.body, page.url, want, diag, opts, 'Latino');
}

// ---------------------------------------------------------------------------
// Danimados (WordPress + Dooplay)
// ---------------------------------------------------------------------------

/** Tarjetas de `/?s=` (`div.result-item`). */
function dmParseSearch(html, base) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<div\b[^>]*class="[^"]*\bresult-item\b[^"]*"[^>]*>([\s\S]{0,2500}?)<\/article>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const block = m[1];
    const href = (/href\s*=\s*["']([^"']*?\/series\/([a-z0-9][a-z0-9-]*)\/?)[^"']*["']/i.exec(block) || []);
    const slug = href[2];
    if (!slug || seen.has(slug)) continue;
    const title = stripTags((/<div[^>]*class="[^"]*\btitle\b[^"]*"[^>]*>([\s\S]{0,200}?)<\/div>/i.exec(block) || [])[1] || '')
      || decodeHtml((/\balt\s*=\s*["']([^"']*)["']/i.exec(block) || [])[1] || '');
    if (!title) continue;
    const img = (/<img\b[^>]*\b(?:data-src|src)\s*=\s*["']([^"']+)["']/i.exec(block) || [])[1];
    const year = (/<span[^>]*class="[^"]*\byear\b[^"]*"[^>]*>\s*(\d{4})/i.exec(block) || [])[1];
    const type = stripTags((/<span[^>]*class="[^"]*\b(?:tvshows|movies)\b[^"]*"[^>]*>([\s\S]{0,20}?)<\/span>/i.exec(block) || [])[1] || '');
    seen.add(slug);
    out.push({
      slug,
      ref: slug,
      kind: /movie/i.test(type) ? 'movie' : 'series',
      title,
      name: title,
      year: year ? Number(year) : yearOf(stripTags(block)),
      poster: img ? absoluteUrl(decodeHtml(img), base) : undefined,
      lang: 'Latino',
    });
    if (out.length >= 24) break;
  }
  return out;
}

/** Episodios de la ficha: `/episodios/<slug>-<S>x<E>/`. */
function dmParseEpisodes(html, slug) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const esc = String(slug || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`/episodios/${esc}-(\\d{1,2})x(\\d{1,4})/?`, 'gi');
  for (const m of s.matchAll(re)) {
    const season = Number(m[1]);
    const episode = Number(m[2]);
    if (!season || !episode) continue;
    const key = `${season}x${episode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ season, episode });
  }
  out.sort((a, b) => (a.season - b.season) || (a.episode - b.episode));
  return out;
}

function dmParseDetail(html, base, slug) {
  const s = String(html || '');
  const title = cleanTitle(metaContent(s, 'og:title'))
    || stripTags((/<h1[^>]*>([\s\S]{0,160}?)<\/h1>/i.exec(s) || [])[1] || '');
  const genres = [...s.matchAll(/href\s*=\s*["'][^"']*\/genero\/[^"']*["'][^>]*>([^<]{2,40})</gi)]
    .map((m) => decodeHtml(m[1]).trim());
  const poster = metaContent(s, 'og:image');
  return {
    title,
    description: metaContent(s, 'og:description')
      || stripTags((/<div[^>]*class="[^"]*(?:wp-content|description|sinopsis)[^"]*"[^>]*>([\s\S]{0,900}?)<\/div>/i.exec(s) || [])[1] || ''),
    poster: poster ? absoluteUrl(poster, base) : undefined,
    genres: [...new Set(genres)].slice(0, 6),
    year: yearOf(metaContent(s, 'og:title')) || yearOf((/year[^>]*>\s*(\d{4})/i.exec(s) || [])[1] || ''),
    episodes: dmParseEpisodes(s, slug),
    kind: /\/peliculas?\//i.test((/canonical[^>]*href\s*=\s*["']([^"']+)["']/i.exec(s) || [])[1] || '') ? 'movie' : 'series',
  };
}

/** Opciones Dooplay del episodio (`data-post` / `data-nume` / `data-type`). */
function dmParseEmbeds(html) {
  return dtp.parsePlayerOptions(html).map((o) => ({
    post: o.post,
    nume: o.nume,
    type: o.type,
    server: o.server,
    lang: o.lang || 'Latino',
    label: o.label,
  }));
}

/**
 * Abre una opción de Dooplay con `admin-ajax` (`doo_player_ajax`) y devuelve
 * el embed real; si el tema expone la ruta REST `dooplayer/v2`, se prueba antes.
 */
async function dmOpenOption(site, opt, pageUrl) {
  const b = site.base();
  const referer = pageUrl || `${b}/`;
  const restUrl = `${b}/wp-json/dooplayer/v2/${encodeURIComponent(opt.post)}/${encodeURIComponent(opt.type)}/${encodeURIComponent(opt.nume)}`;
  try {
    const p = await read(site, restUrl, 'content', { referer, timeoutMs: 9000 });
    if (p.body) {
      let json = null;
      try { json = JSON.parse(p.body); } catch (_) {}
      const url = dtp.embedFromJson(json) || dtp.embedUrlFrom(p.body);
      if (url) return { url, server: opt.server, lang: opt.lang, via: 'rest' };
    }
  } catch (e) {
    log(site.label, `REST ${opt.post}/${opt.nume}:`, e.message);
  }
  try {
    const r = await postForm(`${b}/wp-admin/admin-ajax.php`, {
      action: 'doo_player_ajax',
      post: opt.post,
      nume: opt.nume,
      type: opt.type,
    }, {
      referer,
      timeoutMs: 12000,
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    const json = r.json || (() => { try { return JSON.parse(r.text); } catch (_) { return null; } })();
    const url = dtp.embedFromJson(json) || dtp.embedUrlFrom(r.text);
    if (url) return { url, server: opt.server, lang: opt.lang, via: 'ajax' };
  } catch (e) {
    log(site.label, `admin-ajax ${opt.post}/${opt.nume}:`, e.message);
  }
  return null;
}

async function dmSearch(site, query) {
  const b = site.base();
  const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/`, timeoutMs: 20000 });
  return dmParseSearch(page.body, b).slice(0, 12);
}

async function dmMeta(site, ref) {
  const b = site.base();
  const page = await read(site, `${b}${site.seriesPath(ref)}`, 'content', { referer: `${b}/`, timeoutMs: 20000 });
  const d = dmParseDetail(page.body, b, ref);
  if (!d.title) throw new Error(`Danimados: ficha no encontrada (${ref})`);
  return {
    id: `dm:${ref}`,
    name: d.title,
    poster: d.poster,
    background: d.poster,
    description: d.description || 'Sin sinopsis.',
    genres: d.genres,
    releaseInfo: d.year ? String(d.year) : '',
    kind: d.kind,
    videos: d.episodes.map((v) => ({
      id: `dm:${ref}:${v.season}:${v.episode}`,
      title: `Episodio ${v.episode}`,
      season: v.season,
      episode: v.episode,
    })),
  };
}

async function dmStreams(site, ref, want, opts = {}) {
  const b = site.base();
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Math.max(1, Number(want.episode) || 1);
  const url = `${b}${site.episodePath(ref, season, episode)}`;
  const diag = { site: site.key, page: url, embeds: 0, hls: 0, reason: null };
  const page = await read(site, url, 'content', { referer: `${b}${site.seriesPath(ref)}`, timeoutMs: 20000 });

  const options = dmParseEmbeds(page.body);
  diag.options = options.length;

  const opened = [];
  for (const opt of options.slice(0, 6)) {
    // eslint-disable-next-line no-await-in-loop
    const hit = await dmOpenOption(site, opt, page.url).catch(() => null);
    if (hit) opened.push(hit);
  }
  diag.embeds = opened.length;
  return finishStreams(site, opened, page.body, page.url, want, diag, opts, 'Latino');
}

// ---------------------------------------------------------------------------
// Embeds -> .m3u8
// ---------------------------------------------------------------------------

async function finishStreams(site, embeds, html, pageUrl, want, diag, opts = {}, audio = 'Latino') {
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Math.max(1, Number(want.episode) || 1);
  const out = [];
  const seen = new Set();
  const push = (s) => {
    if (!s || !isHlsUrl(s.url) || seen.has(s.url)) return;
    seen.add(s.url);
    out.push({ audio, source: site.label, season, episode, ...s });
  };

  for (const direct of collectM3u8(html, pageUrl).slice(0, 3)) {
    push({
      url: direct,
      quality: qualityFromUrl(direct),
      server: prettyServer(hostOf(direct)),
      headers: { 'User-Agent': DESKTOP_UA, Referer: pageUrl },
    });
  }

  const list = (embeds || []).filter((e) => e && e.url).slice(0, 10);
  if (list.length) {
    const resolved = await resolveEmbedList(
      list.map((e) => ({ url: e.url, server: e.server, referer: pageUrl })),
      { referer: pageUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe }
    );
    if (resolved && resolved.diag) diag.resolve = resolved.diag;
    for (const r of resolved || []) {
      const meta = list.find((e) => e.url === r.url) || {};
      push({ ...r, ...(meta.lang ? { audio: meta.lang } : {}) });
    }
  }

  diag.hls = out.length;
  if (!out.length) {
    diag.reason = list.length
      ? 'los embeds no devolvieron .m3u8'
      : 'la página no trae reproductores';
    log(site.label, `${diag.page}: ${diag.reason}`);
  }
  return tagDiag(out, diag);
}

// ---------------------------------------------------------------------------
// Interfaz de fuente (compatible con makeSeriesAdapter)
// ---------------------------------------------------------------------------

function createSource(site) {
  return {
    key: `ct-${site.key}`,
    label: site.label,
    site,
    searchShows: (query) => searchShows(query, site),
    getMeta: (ref) => getMeta(ref, site),
    getStreams: (ref, season, episode, opts = {}) => getStreams(ref, season, episode, { ...opts, site }),
  };
}

async function searchShows(query, site) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  return searchCache.getOrSet(`ct:search:${site.key}:${q.toLowerCase()}`, async () => {
    if (site.key === 'lc') return lcSearch(site, q);
    return dmSearch(site, q);
  });
}

async function getMeta(ref, site) {
  return metaCache.getOrSet(`ct:meta:${site.key}:${ref}`, async () => {
    if (site.key === 'lc') return lcMeta(site, ref);
    return dmMeta(site, ref);
  });
}

async function getStreams(ref, season, episode, opts = {}) {
  const site = opts.site || siteOf(opts.siteKey || 'lc');
  const want = { season: Number(season) || 1, episode: Number(episode) || 1 };
  if (site.key === 'lc') return lcStreams(site, ref, want, opts);
  return dmStreams(site, ref, want, opts);
}

module.exports = {
  SITES,
  ACTIVE_SITES,
  siteOf,
  createSource,
  searchShows,
  getMeta,
  getStreams,
  isChallengeError,
  breakerOpen,
  resetBreakers,
  // utilidades y parsers (tests)
  cleanTitle,
  lcParseSearch,
  lcParseEpisodes,
  lcParseDetail,
  lcEpisodePath,
  lcParseEmbeds,
  dmParseSearch,
  dmParseEpisodes,
  dmParseDetail,
  dmParseEmbeds,
  dmOpenOption,
  finishStreams,
};
