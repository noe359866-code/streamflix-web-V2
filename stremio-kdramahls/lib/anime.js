'use strict';

/**
 * Fuentes de anime (latino / castellano / subtitulado)
 *
 *   lat  Latanime       https://latanime.org        Laravel. Buscador /buscar?q=,
 *                                                   ficha /anime/<slug>, episodios
 *                                                   /ver/<slug>-episodio-N con los
 *                                                   embeds en Base64 (`data-player`).
 *   aj   AnimeJara      https://animejara.com       WordPress. /catalogo/?q=, ficha
 *                                                   /anime/<slug>/ o /movie/<slug>/,
 *                                                   episodios /episode/<slug>-SxE
 *                                                   (`const enlaces = [...]` -> player
 *                                                   intermedio con los hosts reales).
 *   ia   InfinityAnime  https://infinityanime.net   WordPress (tema FlexStream). Buscador
 *                                                   /directorio/?s_keyword=, ficha /<slug>/,
 *                                                   episodios /<slug>/episodio-N con botones
 *                                                   `data-embed` (Sub/Dub).
 *
 * Cada ficha publica UNA temporada (los sitios abren "Black Clover 2nd Season" como
 * ficha aparte), así que el emparejamiento fino de IMDb lo resuelve `match.js`.
 *
 * Cloudflare: las tres devuelven retos intermitentes a IPs de datacenter (AnimeJara
 * siempre, Latanime en /buscar). Aquí NO se usan lectores públicos salvo
 * ANIME_READERS=1 (no pasan el reto y gastan presupuesto), cada sitio tiene su
 * cortacircuitos y la búsqueda de Latanime cae al listado alfabético /animes?letra=X,
 * que sí responde sin reto.
 */

const { getPage, getPageFallback } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList, collectM3u8 } = require('./resolvers');
const {
  stripTags, decodeHtml, absoluteUrl, hostOf, pMap, langOf, isHlsUrl,
  qualityFromUrl, prettyServer, DESKTOP_UA, log, tagDiag,
} = require('./util');

const env = (name, def) => String(process.env[name] || def).replace(/\/+$/, '');

// ---------------------------------------------------------------------------
// Sitios
// ---------------------------------------------------------------------------

const SITES = [
  {
    key: 'lat',
    label: 'Latanime',
    base: () => env('LATANIME_BASE', 'https://latanime.org'),
    searchPath: (q) => `/buscar?q=${encodeURIComponent(q)}`,
    letterPath: (letter, page) => `/animes?letra=${encodeURIComponent(letter)}${page > 1 ? `&p=${page}` : ''}`,
    detailPath: (slug) => `/anime/${slug}`,
    episodePath: (slug, n) => `/ver/${slug}-episodio-${n}`,
    movies: false,
  },
  {
    key: 'aj',
    label: 'AnimeJara',
    base: () => env('ANIMEJARA_BASE', 'https://animejara.com'),
    searchPath: (q) => `/catalogo/?q=${encodeURIComponent(q)}`,
    detailPath: (slug, kind) => `/${kind === 'movie' ? 'movie' : 'anime'}/${slug}/`,
    episodePath: (slug, n, season = 1) => `/episode/${slug}-${season}x${n}`,
    movies: true,
  },
  {
    key: 'ia',
    label: 'InfinityAnime',
    base: () => env('INFINITYANIME_BASE', 'https://infinityanime.net'),
    searchPath: (q) => `/directorio/?s_keyword=${encodeURIComponent(q)}`,
    detailPath: (slug) => `/${slug}/`,
    episodePath: (slug, n) => `/${slug}/episodio-${n}/`,
    movies: false,
  },
];

const ENABLED = process.env.ANIME_SITES
  ? String(process.env.ANIME_SITES).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  : SITES.map((s) => s.key);
const ACTIVE_SITES = SITES.filter((s) => ENABLED.includes(s.key));

function siteOf(key) {
  return SITES.find((s) => s.key === key) || SITES[0];
}

// ---------------------------------------------------------------------------
// Red
// ---------------------------------------------------------------------------

const BREAKER_MS = Number(process.env.ANIME_BREAKER_MS || 10 * 60 * 1000);
const breakers = new Map(); // "<sitio>:<ámbito>" -> { until, why }
const READERS_FORCED = process.env.ANIME_READERS === '1';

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
  return /cloudflare|just a moment|challenge|captcha|attention required/i.test(
    `${e.message || ''} ${e.snippet || ''}`
  );
}

function challengeError(site, e) {
  const err = new Error(
    `${site.label} está detrás de un reto de Cloudflare desde esta IP (403). `
    + 'Hace falta una IP residencial, ANIME_UA/ANIME_COOKIE de un navegador ya validado, '
    + 'o ANIME_READERS=1 con un reader que resuelva el reto.'
  );
  err.challenge = true;
  err.status = (e && e.status) || 403;
  return err;
}

/** GET con la política de estas webs (sin lectores salvo ANIME_READERS=1). */
async function fetchPage(site, url, opts = {}) {
  const { referer = `${site.base()}/`, timeoutMs = 12000 } = opts;
  const headers = {};
  const ua = String(process.env.ANIME_UA || '').trim();
  const cookie = String(process.env.ANIME_COOKIE || '').trim();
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
    const e = new Error(`${site.label}: en pausa tras un bloqueo de Cloudflare`);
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
const letterCache = new Cache(30 * 60 * 1000, 40);

function decodeB64(value) {
  try {
    const raw = String(value || '').replace(/\s+/g, '');
    if (!raw || raw.length < 8 || !/^[A-Za-z0-9+/=_-]+$/.test(raw)) return '';
    const norm = raw.replace(/-/g, '+').replace(/_/g, '/');
    const out = Buffer.from(norm, 'base64').toString('utf8').trim();
    return /^[\x20-\x7E\u00A1-\u00FF]+$/.test(out) ? out : '';
  } catch (_) {
    return '';
  }
}

function metaContent(html, prop) {
  const s = String(html || '');
  const a = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${prop}["'][^>]*\\bcontent\\s*=\\s*["']([^"']*)["']`, 'i');
  const b = new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${prop}["']`, 'i');
  return decodeHtml(((a.exec(s) || b.exec(s) || [])[1] || '')).trim();
}

/** "Ver Black Clover Latino Online | Latanime" -> "Black Clover Latino" */
function cleanTitle(raw) {
  return stripTags(raw || '')
    .replace(/^ver\s+/i, '')
    .replace(/\s*\|\s*[^|]*$/, '')
    .replace(/\s+ver\s+(?:anime|serie|pel[ií]cula|dorama)\b.*$/i, '')
    .replace(/\s+[-–]\s+(?:anime ?jara|infinity ?anime|latanime)\b.*$/i, '')
    .replace(/\s+(?:online|gratis|hd|completo)\b.*$/i, '')
    .trim();
}

function yearOf(text) {
  const m = /\b((?:19|20)\d{2})\b/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

/** Idioma que anuncia una ficha o un servidor. */
function langFromText(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(?:lat|latino|latina)\b/.test(t)) return 'Latino';
  if (/\b(?:cast|castellano)\b/.test(t)) return 'Castellano';
  if (/\b(?:dub|doblaje|doblada)\b/.test(t)) return 'Latino';
  if (/\b(?:sub|subtitulad[oa]s?|jap|japon[eé]s)\b/.test(t)) return 'Subtitulado';
  return '';
}

function cardFrom(parts) {
  const title = parts.title;
  const kind = parts.kind === 'movie' ? 'movie' : 'series';
  return {
    slug: parts.slug,
    kind,
    ref: parts.slug,
    title,
    name: title,
    year: yearOf(`${parts.text || ''} ${title}`),
    poster: parts.poster ? absoluteUrl(parts.poster, parts.base) || undefined : undefined,
    lang: langFromText(`${title} ${parts.text || ''}`),
  };
}

// ---------------------------------------------------------------------------
// Latanime
// ---------------------------------------------------------------------------

function latParseSearch(html, base) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*["'][^"']*\/anime\/([a-z0-9][a-z0-9-]*)[^"']*["'][^>]*>([\s\S]{0,1200}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const slug = m[1].toLowerCase();
    if (!slug || seen.has(slug)) continue;
    const inner = m[2];
    const h3 = stripTags((/<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(inner) || [])[1] || '');
    const alt = decodeHtml((/\balt\s*=\s*["']([^"']*)["']/i.exec(inner) || [])[1] || '');
    const img = (/<img\b[^>]*\bdata-src\s*=\s*["']([^"']+)["']/i.exec(inner) || /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(inner) || [])[1];
    const title = h3 || alt || slug.replace(/-/g, ' ');
    if (!title) continue;
    seen.add(slug);
    out.push(cardFrom({
      slug, kind: 'series', title, text: stripTags(inner), poster: img, base,
    }));
    if (out.length >= 30) break;
  }
  return out;
}

function latParseDetail(html, base) {
  const s = String(html || '');
  const title = stripTags((/<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(s) || [])[1] || '') || cleanTitle(metaContent(s, 'og:title'));
  const description = metaContent(s, 'og:description')
    || stripTags((/<p[^>]*>([\s\S]{40,900}?)<\/p>/i.exec(s) || [])[1] || '');
  const poster = metaContent(s, 'og:image');
  const genres = [...s.matchAll(/\/genero\/[^"']*["'][^>]*>[\s\S]{0,60}?<div[^>]*>([\s\S]{0,60}?)<\/div>/gi)]
    .map((m) => stripTags(m[1])).filter(Boolean);
  const episodes = [];
  const seen = new Set();
  for (const m of s.matchAll(/\/ver\/([a-z0-9-]+?)-episodio-(\d{1,5})\b/gi)) {
    const n = Number(m[2]);
    if (!Number.isFinite(n) || n < 1 || seen.has(n)) continue;
    seen.add(n);
    episodes.push({ season: 1, episode: n, slug: m[1] });
  }
  episodes.sort((a, b) => a.episode - b.episode);
  const declared = Number((/episodios?\s*:?\s*(\d{1,4})/i.exec(stripTags(s)) || [])[1] || 0);
  return {
    title,
    description,
    poster: poster ? absoluteUrl(poster, base) : undefined,
    genres: [...new Set(genres)].slice(0, 6),
    year: yearOf((/<span class="span-tiempo[^"]*">([\s\S]{0,80}?)<\/span>/i.exec(s) || [])[1] || ''),
    episodes,
    declared,
    kind: 'series',
  };
}

/** `data-player` en Base64 -> URL del embed. */
function latParseEpisode(html) {
  const out = [];
  const seen = new Set();
  const push = (url, name) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
    seen.add(u);
    out.push({ url: u, server: prettyServer(name || hostOf(u)), lang: '' });
  };
  for (const m of String(html || '').matchAll(/<a\b[^>]*\bdata-player\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)) {
    push(decodeB64(m[1]) || (/^https?:\/\//i.test(m[1]) ? m[1] : ''), stripTags(m[2]));
    if (out.length >= 12) break;
  }
  // El reproductor propio (`/reproductor?url=…`) queda como plan B.
  const key = (/<div\b[^>]*class="[^"]*\bplayer\b[^"]*"[^>]*\bdata-key="([^"]+)"/i.exec(String(html || '')) || [])[1];
  const proxy = key ? decodeB64(key) : '';
  return { embeds: out, proxy: /^https?:\/\//i.test(proxy) ? proxy : '' };
}

/**
 * Latanime: `/buscar` está detrás de un reto de Cloudflare que responde 403 a
 * cualquier IP de datacenter. Un 403 ahí además aparca el host entero en la
 * lista negra (20 min) y dejaría sin ficha ni episodios a un sitio que sí
 * funciona, así que el buscador real es el listado alfabético
 * `/animes?letra=X` (responde 200) filtrado en memoria. `/buscar` solo se usa
 * si se pide explícitamente con `LATANIME_BUSCAR=1`.
 */
const LAT_BUSCAR = process.env.LATANIME_BUSCAR === '1';
const LAT_PROXY = process.env.LATANIME_PROXY === '1';

async function latSearch(site, query) {
  if (!LAT_BUSCAR) return latSearchByLetter(site, query);
  const b = site.base();
  try {
    const page = await read(site, `${b}${site.searchPath(query)}`, 'search', { referer: `${b}/` });
    const hits = latParseSearch(page.body, b);
    if (hits.length) return hits;
  } catch (e) {
    if (!isChallengeError(e)) throw e;
    log(site.label, 'buscador con reto de Cloudflare; se usa el listado por letra');
  }
  return latSearchByLetter(site, query);
}

/** Plan B: /animes?letra=X (sin reto) y se afina en memoria. */
async function latSearchByLetter(site, query) {
  const b = site.base();
  const letter = (String(query || '').trim()[0] || 'a').toLowerCase();
  if (!/[a-z0-9]/.test(letter)) return [];
  const rows = await letterCache.getOrSet(`lat:letter:${letter}`, async () => {
    const acc = [];
    for (let page = 1; page <= 3; page++) {
      // eslint-disable-next-line no-await-in-loop
      const p = await read(site, `${b}${site.letterPath(letter, page)}`, 'letter', { referer: `${b}/`, timeoutMs: 15000 });
      const hits = latParseSearch(p.body, b);
      acc.push(...hits);
      if (hits.length < 15) break;
    }
    return acc.slice(0, 150);
  });
  const words = String(query || '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const scored = rows.map((r) => {
    const t = r.title.toLowerCase();
    const hits = words.filter((w) => t.includes(w)).length;
    return { r, hits };
  }).filter((x) => !words.length || x.hits > 0);
  scored.sort((a, b2) => b2.hits - a.hits);
  return scored.slice(0, 20).map((x) => x.r);
}

async function latMeta(site, slug) {
  const b = site.base();
  const page = await read(site, `${b}${site.detailPath(slug)}`, 'content', { referer: `${b}/`, timeoutMs: 15000 });
  const d = latParseDetail(page.body, b);
  if (!d.title) throw new Error(`Latanime: ficha no encontrada (${slug})`);
  const episodes = d.episodes.length
    ? d.episodes
    : Array.from({ length: Math.min(d.declared || 1, 500) }, (_, i) => ({ season: 1, episode: i + 1 }));
  return {
    id: `lat:${slug}`,
    name: d.title,
    poster: d.poster,
    background: d.poster,
    description: d.description || 'Sin sinopsis.',
    genres: d.genres,
    releaseInfo: d.year ? String(d.year) : '',
    kind: 'series',
    videos: episodes.map((v) => ({
      id: `lat:${slug}:${v.episode}`,
      title: `Episodio ${v.episode}`,
      season: 1,
      episode: v.episode,
    })),
  };
}

async function latStreams(site, slug, want, opts = {}) {
  const b = site.base();
  const n = Math.max(1, Number(want.episode) || 1);
  const url = `${b}${site.episodePath(slug, n)}`;
  const diag = { site: site.key, page: url, embeds: 0, hls: 0, reason: null };
  const page = await read(site, url, 'content', { referer: `${b}${site.detailPath(slug)}`, timeoutMs: 15000 });
  const parsed = latParseEpisode(page.body);
  diag.embeds = parsed.embeds.length;
  const audio = langFromText(`${slug} ${stripTags((/<h2[^>]*>([\s\S]{0,160}?)<\/h2>/i.exec(page.body) || [])[1] || '')}`) || 'Latino';
  const first = await finishStreams(site, parsed.embeds, page.body, page.url, want, diag, opts, audio);
  if (first.length) return first;

  // Plan B (opcional): pasar los embeds por el reproductor propio del sitio.
  // Cuesta una tanda de peticiones más, así que solo se usa con LATANIME_PROXY=1.
  if (LAT_PROXY && parsed.proxy && parsed.embeds.length && !breakerOpen(site, 'content')) {
    const viaProxy = parsed.embeds.map((e) => ({
      url: `${parsed.proxy.replace(/=$/, '')}${encodeURIComponent(e.url)}`,
      server: e.server,
      lang: e.lang,
      proxy: true,
    }));
    const firstDiag = { embeds: diag.embeds, hls: diag.hls, reason: diag.reason, resolve: diag.resolve };
    diag.proxy = viaProxy.length;
    diag.first = firstDiag;
    const second = await finishStreams(site, viaProxy, '', page.url, want, diag, opts, audio);
    if (second.length) return second;
  }
  return first;
}

// ---------------------------------------------------------------------------
// AnimeJara
// ---------------------------------------------------------------------------

const AJ_SKIP_SLUG = /^(?:catalogo|emision|comunidad|peticiones|login|registro|anime|movie|episode|genero|tag|contacto|dmca|politica|privacidad|wp-.*|feed|xmlrpc\.php)$/i;

function ajParseSearch(html, base) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*["'][^"']*?\/(anime|movie)\/([a-z0-9][a-z0-9-]*)\/?[^"']*["'][^>]*>([\s\S]{0,1400}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const kind = m[1].toLowerCase() === 'movie' ? 'movie' : 'series';
    const slug = m[2].toLowerCase();
    if (!slug || AJ_SKIP_SLUG.test(slug) || seen.has(`${kind}:${slug}`)) continue;
    const inner = m[3];
    const strong = stripTags((/<strong[^>]*>([\s\S]*?)<\/strong>/i.exec(inner) || [])[1] || '');
    const head = stripTags((/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(inner) || [])[1] || '');
    const alt = decodeHtml((/\balt\s*=\s*["']([^"']*)["']/i.exec(inner) || [])[1] || '');
    const img = (/<img\b[^>]*\b(?:data-src|src)\s*=\s*["']([^"']+)["']/i.exec(inner) || [])[1];
    const title = strong || head || alt || slug.replace(/-/g, ' ');
    if (!title || title.length < 2) continue;
    seen.add(`${kind}:${slug}`);
    const text = stripTags(inner);
    const lang = langFromText(inner) || 'Latino';
    out.push({ ...cardFrom({ slug, kind, title, text, poster: img, base }), lang });
    if (out.length >= 30) break;
  }
  return out;
}

/** Episodios de la ficha a partir de los enlaces /episode/<slug>-<S>x<E>. */
function ajParseEpisodes(html) {
  const out = [];
  const seen = new Set();
  for (const m of String(html || '').matchAll(/\/episode\/[a-z0-9-]+?-(\d{1,2})x(\d{1,4})\/?/gi)) {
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

function ajEpisodeCount(html) {
  const m = /episodios?\s*[:·]?\s*(\d{1,4})/i.exec(stripTags(html));
  return m ? Number(m[1]) : 0;
}

function ajParseDetail(html, base, kind = 'series') {
  const s = String(html || '');
  const title = cleanTitle(metaContent(s, 'og:title'))
    || stripTags((/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(s) || [])[1] || '');
  const poster = metaContent(s, 'og:image');
  const genres = [...s.matchAll(/\/catalogo\/\?[^"']*?(?:genero|tag|gen)=([^"'&#]+)/gi)]
    .map((m) => decodeURIComponent(m[1]).replace(/\+/g, ' ')).filter((g) => g && g.length < 30);
  return {
    title,
    description: metaContent(s, 'og:description') || stripTags((/<p[^>]*class="[^"]*sinopsis[^"]*"[^>]*>([\s\S]{0,600}?)<\/p>/i.exec(s) || [])[1] || ''),
    poster: poster ? absoluteUrl(poster, base) : undefined,
    genres: [...new Set(genres)].slice(0, 6),
    year: yearOf(metaContent(s, 'og:title')) || yearOf(metaContent(s, 'og:description')),
    episodes: ajParseEpisodes(s),
    declared: ajEpisodeCount(s),
    kind,
  };
}

/** URLs de player del episodio: `const enlaces = [...]`, `movieLinks` o el iframe. */
function ajParseEmbeds(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const u = decodeHtml(String(raw || '').replace(/\\\//g, '/')).trim();
    if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
    seen.add(u);
    out.push({ url: u, server: prettyServer(hostOf(u)), lang: '' });
  };
  const arr = /const\s+(?:enlaces|movieLinks)\s*=\s*(\[[\s\S]{0,5000}?\])/i.exec(s);
  if (arr) for (const m of arr[1].matchAll(/["']([^"']+)["']/g)) push(m[1]);
  for (const m of s.matchAll(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) push(m[1]);
  return out.slice(0, 10);
}

/**
 * Los players de AnimeJara son páginas intermedias
 * (`multiplayer.streamhj.top/...`) que listan los hosts reales con
 * `playVideo("https://host/e/…")`; se abren y se extraen.
 */
async function expandPlayerPage(site, embed, referer) {
  if (!/multiplayer|streamhj/i.test(embed.url)) return [embed];
  try {
    const page = await read(site, embed.url, 'content', { referer, timeoutMs: 12000 });
    const out = [];
    const seen = new Set();
    for (const m of page.body.matchAll(/playVideo\(\s*(?:&quot;|["'])([^"'&]+?)(?:&quot;|["'])\s*\)/gi)) {
      let u = decodeHtml(m[1].replace(/\\\//g, '/')).trim();
      if (!/^https?:\/\//i.test(u)) continue;
      // `nyuu.streamhj.top/...go.php?v=<url real>` envuelve al host de verdad.
      const inner = /[?&]v=(\w+:\/\/.+)$/i.exec(u);
      if (inner) u = decodeURIComponent(inner[1]);
      if (seen.has(u)) continue;
      seen.add(u);
      out.push({ url: u, server: prettyServer(hostOf(u)), lang: '' });
    }
    if (out.length) return out;
  } catch (e) {
    log(site.label, 'player intermedio:', e.message);
  }
  return [embed];
}

async function ajMeta(site, slug, kind = 'series') {
  const b = site.base();
  const page = await read(site, `${b}${site.detailPath(slug, kind)}`, 'content', { referer: `${b}/`, timeoutMs: 15000 });
  const d = ajParseDetail(page.body, b, kind);
  if (!d.title) throw new Error(`AnimeJara: ficha no encontrada (${slug})`);
  let videos = d.episodes;
  if (!videos.length) {
    if (kind === 'movie') {
      videos = [{ season: 1, episode: 1 }];
    } else {
      videos = Array.from({ length: Math.min(d.declared || 1, 500) }, (_, i) => ({ season: 1, episode: i + 1 }));
    }
  }
  return {
    id: `aj:${slug}`,
    name: d.title,
    poster: d.poster,
    background: d.poster,
    description: d.description || 'Sin sinopsis.',
    genres: d.genres,
    releaseInfo: d.year ? String(d.year) : '',
    kind: kind === 'movie' ? 'movie' : 'series',
    videos: videos.map((v) => ({
      id: `aj:${slug}:${v.season}:${v.episode}`,
      title: kind === 'movie' ? d.title : `Episodio ${v.episode}`,
      season: v.season,
      episode: v.episode,
    })),
  };
}

async function ajStreams(site, slug, want, opts = {}) {
  const b = site.base();
  const movie = want.movie === true;
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Math.max(1, Number(want.episode) || 1);
  const referer = `${b}${site.detailPath(slug, movie ? 'movie' : 'series')}`;
  const paths = movie
    ? [`${b}${site.detailPath(slug, 'movie')}`]
    : [`${b}${site.episodePath(slug, episode, season)}`, `${b}${site.episodePath(slug, episode, season)}/`];

  const diag = { site: site.key, page: paths[0], embeds: 0, hls: 0, reason: null };
  let page = null;
  let lastErr = null;
  for (const url of paths) {
    try {
      // eslint-disable-next-line no-await-in-loop
      page = await read(site, url, 'content', { referer, timeoutMs: 15000 });
      if (page && ajParseEmbeds(page.body).length) break;
      // Sin embeds y sin player: puede ser la ficha, no el episodio.
      if (page && !/no (?:encontrad|existe)|404|not found/i.test(page.body.slice(0, 4000))) break;
    } catch (e) {
      lastErr = e;
      page = null;
    }
  }
  if (!page) throw lastErr || new Error('AnimeJara: episodio no encontrado');

  const direct = ajParseEmbeds(page.body);
  diag.embeds = direct.length;
  const expanded = (await pMap(direct, (e) => expandPlayerPage(site, e, page.url), 3))
    .filter(Boolean).flat();
  const embeds = expanded.length ? expanded : direct;
  diag.expanded = embeds.length;
  const audio = langFromText(`${slug} ${stripTags((/<h1[^>]*>([\s\S]{0,160}?)<\/h1>/i.exec(page.body) || [])[1] || '')}`) || 'Latino';
  return finishStreams(site, embeds, page.body, page.url, want, diag, opts, audio);
}

// ---------------------------------------------------------------------------
// InfinityAnime
// ---------------------------------------------------------------------------

const IA_SKIP_SLUG = /^(?:directorio|calendario|genero|tag|anime|ver|contacto|dmca|politica|privacidad|wp-.*|feed|comments|sample-page|login|registro|mi-lista)$/i;

function iaParseSearch(html, base) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href\s*=\s*["'](?:https?:\/\/(?:www\.)?infinityanime\.net)?\/([a-z0-9][a-z0-9-]*)\/?["'][^>]*>([\s\S]{0,1000}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const slug = m[1].toLowerCase();
    if (!slug || IA_SKIP_SLUG.test(slug) || seen.has(slug)) continue;
    const inner = m[2];
    const head = stripTags((/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(inner) || [])[1] || '');
    const alt = decodeHtml((/\balt\s*=\s*["']([^"']*)["']/i.exec(inner) || [])[1] || '');
    const img = (/<img\b[^>]*\b(?:data-src|src)\s*=\s*["']([^"']+)["']/i.exec(inner) || [])[1];
    const text = stripTags(inner);
    const title = head || alt || '';
    if (!title || title.length < 2) continue;
    seen.add(slug);
    const kind = /pel[ií]cula|\bmovie\b/i.test(title) ? 'movie' : 'series';
    out.push({ ...cardFrom({ slug, kind, title, text, poster: img, base }), lang: langFromText(`${title} ${text}`) || 'Subtitulado' });
    if (out.length >= 30) break;
  }
  return out;
}

function iaParseDetail(html, base) {
  const s = String(html || '');
  const title = cleanTitle(metaContent(s, 'og:title'))
    || stripTags((/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(s) || [])[1] || '');
  const poster = metaContent(s, 'og:image');
  const episodes = [];
  const seen = new Set();
  for (const m of s.matchAll(/<a\b[^>]*class="[^"]*fs-eprow[^"]*"[^>]*data-num="(\d{1,4})"/gi)) {
    const n = Number(m[1]);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    episodes.push({ season: 1, episode: n });
  }
  if (!episodes.length) {
    for (const m of s.matchAll(/\/episodio-(\d{1,4})\/?/gi)) {
      const n = Number(m[1]);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      episodes.push({ season: 1, episode: n });
    }
  }
  episodes.sort((a, b) => a.episode - b.episode);
  return {
    title,
    description: stripTags((/<div[^>]*class="[^"]*fs-single__syn[^"]*"[^>]*>([\s\S]{0,900}?)<\/div>/i.exec(s) || [])[1] || '')
      || metaContent(s, 'og:description'),
    poster: poster ? absoluteUrl(poster, base) : undefined,
    genres: [...s.matchAll(/\/genero\/[^"']*["'][^>]*>([^<]{2,30})</gi)].map((m) => decodeHtml(m[1]).trim()),
    year: yearOf(metaContent(s, 'og:title')) || yearOf((/Emitido[\s\S]{0,80}?(\d{4})/i.exec(s) || [])[1] || ''),
    episodes,
    kind: 'series',
  };
}

/**
 * Botones `class="fs-server" data-embed="…"` agrupados por idioma
 * (el rótulo anterior es `Sub:` o `Dub:`).
 */
function iaParseEmbeds(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  let label = '';
  const re = /<span[^>]*class="[^"]*fs-servers__label[^"]*"[^>]*>([^<]{0,24})<|<button\b[^>]*class="[^"]*fs-server\b[^"]*"[^>]*data-embed="([^"]+)"[^>]*>([\s\S]{0,60}?)<\/button>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    if (m[1] != null) {
      label = stripTags(m[1]);
      continue;
    }
    const url = decodeHtml(m[2] || '').trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const name = stripTags(m[3] || '') || hostOf(url);
    out.push({
      url,
      server: prettyServer(name),
      lang: langFromText(label) || langFromText(name) || 'Subtitulado',
    });
    if (out.length >= 14) break;
  }
  const frame = (/<iframe\b[^>]*\bid="fs-player-frame"[^>]*\bdata-src="([^"]+)"/i.exec(s) || [])[1];
  if (frame && /^https?:\/\//i.test(frame) && !seen.has(frame)) {
    out.unshift({ url: decodeHtml(frame), server: prettyServer(hostOf(frame)), lang: '' });
  }
  return out;
}

async function iaMeta(site, slug) {
  const b = site.base();
  const page = await read(site, `${b}${site.detailPath(slug)}`, 'content', { referer: `${b}/`, timeoutMs: 15000 });
  const d = iaParseDetail(page.body, b);
  if (!d.title) throw new Error(`InfinityAnime: ficha no encontrada (${slug})`);
  const videos = d.episodes.length ? d.episodes : [{ season: 1, episode: 1 }];
  return {
    id: `ia:${slug}`,
    name: d.title,
    poster: d.poster,
    background: d.poster,
    description: d.description || 'Sin sinopsis.',
    genres: [...new Set(d.genres)].slice(0, 6),
    releaseInfo: d.year ? String(d.year) : '',
    kind: 'series',
    videos: videos.map((v) => ({
      id: `ia:${slug}:${v.episode}`,
      title: `Episodio ${v.episode}`,
      season: 1,
      episode: v.episode,
    })),
  };
}

async function iaStreams(site, slug, want, opts = {}) {
  const b = site.base();
  const n = Math.max(1, Number(want.episode) || 1);
  const url = `${b}${site.episodePath(slug, n)}`;
  const diag = { site: site.key, page: url, embeds: 0, hls: 0, reason: null };
  const page = await read(site, url, 'content', { referer: `${b}${site.detailPath(slug)}`, timeoutMs: 15000 });
  const embeds = iaParseEmbeds(page.body);
  diag.embeds = embeds.length;
  return finishStreams(site, embeds, page.body, page.url, want, diag, opts);
}

// ---------------------------------------------------------------------------
// Embeds -> .m3u8
// ---------------------------------------------------------------------------

async function finishStreams(site, embeds, html, pageUrl, want, diag, opts = {}, audio = '') {
  const movie = want.movie === true;
  const season = movie ? 1 : (Number(want.season) || 1);
  const episode = movie ? null : (Number(want.episode) || 1);
  const out = [];
  const seen = new Set();
  const push = (s) => {
    if (!s || !isHlsUrl(s.url) || seen.has(s.url)) return;
    seen.add(s.url);
    out.push({
      audio: audio || 'Latino',
      source: site.label,
      ...(movie ? { episode: null, season: 1 } : { season, episode }),
      ...s,
    });
  };

  // m3u8 servido directamente en la página
  for (const direct of collectM3u8(html, pageUrl).slice(0, 3)) {
    push({
      url: direct,
      quality: qualityFromUrl(direct),
      server: prettyServer(hostOf(direct)),
      headers: { 'User-Agent': DESKTOP_UA, Referer: pageUrl },
    });
  }

  const list = (embeds || []).filter((e) => e && e.url).slice(0, 12);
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
// Interfaz de fuente
// ---------------------------------------------------------------------------

/** Compatible con `makeSeriesAdapter` de pipeline.js. */
function createSource(site) {
  return {
    key: `an-${site.key}`,
    label: site.label,
    site,
    searchShows: (query) => searchShows(query, site),
    getMeta: (slug, kind) => getMeta(slug, site, kind),
    getStreams: (slug, season, episode, opts = {}) => getStreams(slug, season, episode, { ...opts, site }),
    getMovieStreams: (slug, opts = {}) => getStreams(slug, 1, 1, { ...opts, site, movie: true }),
  };
}

async function searchShows(query, site) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  return searchCache.getOrSet(`an:search:${site.key}:${q.toLowerCase()}`, async () => {
    if (site.key === 'lat') return latSearch(site, q);
    const b = site.base();
    const page = await read(site, `${b}${site.searchPath(q)}`, 'search', { referer: `${b}/`, timeoutMs: 15000 });
    const hits = site.key === 'aj' ? ajParseSearch(page.body, b) : iaParseSearch(page.body, b);
    return hits.slice(0, 12);
  });
}

async function getMeta(slug, site, kind = 'series') {
  const key = `an:meta:${site.key}:${kind}:${slug}`;
  return metaCache.getOrSet(key, async () => {
    if (site.key === 'lat') return latMeta(site, slug);
    if (site.key === 'aj') return ajMeta(site, slug, kind);
    return iaMeta(site, slug);
  });
}

async function getStreams(slug, season, episode, opts = {}) {
  const site = opts.site || siteOf(opts.siteKey || 'lat');
  const want = {
    movie: opts.movie === true,
    season: Number(season) || 1,
    episode: Number(episode) || 1,
  };
  if (site.key === 'lat') return latStreams(site, slug, want, opts);
  if (site.key === 'aj') return ajStreams(site, slug, want, opts);
  return iaStreams(site, slug, want, opts);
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
  // parsers (tests)
  decodeB64,
  cleanTitle,
  langFromText,
  latParseSearch,
  latParseDetail,
  latParseEpisode,
  ajParseSearch,
  ajParseDetail,
  ajParseEpisodes,
  ajEpisodeCount,
  ajParseEmbeds,
  iaParseSearch,
  iaParseDetail,
  iaParseEmbeds,
  expandPlayerPage,
  finishStreams,
};
