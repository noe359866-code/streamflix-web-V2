'use strict';

/**
 * PelisPedia (https://pelispedia.is) — películas y series en español
 * (latino / castellano / VOSE), sobre WordPress con un tema propio.
 *
 * Rutas (verificadas en vivo, 2026-11):
 *
 *   buscador   /?s=<texto>                                    -> <article> con /pelicula/… y /serie/…
 *   película   /pelicula/<slug>/                              -> OPCIONES 1..N (iframes)
 *   serie      /serie/<slug>/                                 -> /capitulo/<slug>-temporada-<S>-capitulo-<E>/
 *   episodio   /capitulo/<slug>-temporada-<S>-capitulo-<E>/   -> mismas OPCIONES
 *   temporadas POST /wp-admin/admin-ajax.php  action=action_select_season&season&post
 *
 * Reproductores: cada pestaña "OPCIÓN N -Latino/Castellano/VOSE" inyecta un
 * `<iframe>` de la familia `trembed`. Esos wrappers abren a su vez un iframe de
 * `fastream.to`, cuyo `file:"…m3u8"` viene empaquetado (packer de Dean Edwards)
 * y `resolvers.js` ya sabe extraer. Los enlaces de descarga llevan a
 * 1fichier/Uptobox a través de pastea.me: no son reproducibles y se ignoran.
 *
 * Si el episodio no está en la lista de la ficha se pide por AJAX a
 * `action_select_season`; si el sitio publica además un `.mp4`/`.webm` directo,
 * también se entrega (Stremio lo reproduce sin proxy).
 */

const { getPageFallback, postForm } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const dm = require('./directMedia');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl, isAdUrl,
  qualityFromUrl, prettyServer, log, tagDiag, pMap, withTimeout,
} = require('./util');

const SOURCE = 'PelisPedia';
const KEY = 'ppd';

function base() {
  return String(process.env.PELISPEDIA_BASE || 'https://pelispedia.is').replace(/\/+$/, '');
}

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const streamCache = new Cache(10 * 60 * 1000, 200);

const SKIP_HOST = /(google|gstatic|doubleclick|googletagmanager|google-analytics|facebook|twitter|telegram|whatsapp|instagram|tiktok|cloudflare|cdn-cgi|histats|disqus|pastea\.me|1fichier|uptobox|mega\.nz|gofile)/i;

/** Etiquetas de idioma del tema: "OPCIÓN 1 -Latino", "OPCIÓN 3 -VOSE"… */
function audioFromLabel(label) {
  const s = String(label || '');
  if (/latino/i.test(s)) return 'Latino';
  if (/castellano/i.test(s)) return 'Castellano';
  if (/vose|subt[ií]tulado|sub\b/i.test(s)) return 'Sub Español';
  return '';
}

function cleanTitle(raw) {
  let t = decodeHtml(String(raw || '')).trim();
  t = stripTags(t).replace(/\s+/g, ' ').trim();
  t = t.replace(/^(ver|you searched for)\s+/i, '');
  t = t.replace(/\s*[-–|]\s*pelispedia.*$/i, '');
  // "Matrix Completa en HD", "Ben 10 Temporadas Completas en HD"…
  t = t.replace(/\s+(?:temporadas?\s+completas?|serie\s+completa|complet[ao])\s+en\s+hd\s*$/i, '');
  t = t.replace(/\s+(?:online|en\s+hd|complet[ao])\s*$/i, '');
  return t.slice(0, 160);
}

// ---------------------------------------------------------------------------
// Buscador
// ---------------------------------------------------------------------------

/**
 * Tarjetas del buscador. Cada resultado es un `<article>` con `a.lnk-blk` a la
 * ficha, el título en `.entry-title`, el año y la calidad en texto suelto y la
 * carátula (normalmente en `image.tmdb.org`). Se acepta tanto `<article>` como
 * el `href` suelto: el tema ha cambiado el envoltorio más de una vez.
 */
function parseSearch(html, pageUrl = '') {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const baseUrl = pageUrl || `${base()}/`;

  const push = (href, inner, attrs) => {
    const url = absoluteUrl(String(href || '').replace(/&amp;/g, '&'), baseUrl);
    if (!url) return;
    let path = '';
    try { path = new URL(url).pathname; } catch (_) { return; }
    const m = /^\/(pelicula|serie)\/([a-z0-9][a-z0-9-]*)\/?$/i.exec(path);
    if (!m) return;
    if (seen.has(path)) return;
    const kind = m[1].toLowerCase() === 'serie' ? 'series' : 'movie';
    const title = cleanTitle(
      (/class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]{0,200}?)<\//i.exec(inner) || [])[1]
      || (/<h[1-3][^>]*>([\s\S]{0,200}?)<\/h[1-3]>/i.exec(inner) || [])[1]
      || (/<img\b[^>]*\balt=["']([^"']+)["']/i.exec(inner) || [])[1]
      || (/<img\b[^>]*\btitle=["']([^"']+)["']/i.exec(inner) || [])[1]
      || (/\btitle=["']([^"']+)["']/i.exec(attrs || '') || [])[1]
      || ''
    ) || m[2].replace(/-/g, ' ');
    if (!title) return;
    let poster = '';
    for (const img of inner.matchAll(/<img\b[^>]*>/gi)) {
      for (const a of img[0].matchAll(/\b(?:data-src|data-lazy-src|src)=["']?([^"'\s>]+)["']?/gi)) {
        if (/^data:/i.test(a[1])) continue;
        if (!/\.(?:jpe?g|png|webp|avif)(?:[?#]|$)/i.test(a[1])) continue;
        poster = absoluteUrl(a[1], url) || '';
      }
    }
    const text = stripTags(inner);
    const year = (/\b((?:19|20)\d{2})\b/.exec(text) || [])[1];
    seen.add(path);
    out.push({
      title,
      ref: url,
      url,
      slug: m[2],
      kind,
      poster,
      year: year ? Number(year) : null,
    });
  };

  const artRe = /<article\b([^>]*)>([\s\S]{0,4000}?)<\/article>/gi;
  let a;
  // eslint-disable-next-line no-cond-assign
  while ((a = artRe.exec(s)) !== null) {
    const inner = a[2] || '';
    const href = (/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*class=["'][^"']*lnk-blk/i.exec(inner) || [])[1]
      || (/<a\b[^>]*class=["'][^"']*lnk-blk[^"']*["'][^>]*\bhref=["']([^"']+)["']/i.exec(inner) || [])[1]
      || (/<a\b[^>]*\bhref=["']([^"']*\/(?:pelicula|serie)\/[^"']+)["']/i.exec(inner) || [])[1];
    if (href) push(href, inner, a[1]);
  }

  // Respaldo: enlaces sueltos a fichas (y su título cercano).
  if (!out.length) {
    const re = /<a\b([^>]*)>([\s\S]{0,1200}?)<\/a>/gi;
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) {
      const href = (/\bhref=["']([^"']+)["']/i.exec(m[1]) || [])[1];
      if (!href || !/\/(?:pelicula|serie)\//i.test(href)) continue;
      push(href, m[2] || '', m[1]);
    }
  }
  return out.slice(0, 30);
}

async function searchShows(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const fetchPage = opts.fetchPage || getPageFallback;
  return searchCache.getOrSet(`${KEY}:s:${q.toLowerCase()}`, async () => {
    const url = `${base()}/?s=${encodeURIComponent(q)}`;
    const page = await fetchPage(url, { timeoutMs: 12000, referer: `${base()}/` });
    return parseSearch(page.body, page.url || url);
  });
}

// ---------------------------------------------------------------------------
// Ficha / episodios
// ---------------------------------------------------------------------------

function normalizeRef(ref) {
  const r = String(ref || '');
  if (/^https?:\/\//i.test(r)) return r;
  return absoluteUrl(r, `${base()}/`) || `${base()}/${r.replace(/^\/+/, '')}`;
}

/** Cualquier enlace de episodio del tema, en sus dos formatos conocidos. */
function parseEpisodes(html) {
  const s = String(html || '');
  const eps = [];
  const seen = new Set();
  const push = (url, season, episode) => {
    const abs = absoluteUrl(url, `${base()}/`);
    const S = Number(season) || 1;
    const E = Number(episode);
    if (!abs || !E) return;
    const key = abs.split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    eps.push({ season: S, episode: E, url: abs });
  };
  const patterns = [
    // /capitulo/<slug>-temporada-1-capitulo-2/  (formato actual)
    /href=["']([^"']*\/capitulo\/[^"']*?-temporada-(\d{1,2})-capitulo-(\d{1,4})\/?)[^"']*["']/gi,
    // /serie/<slug>/temporada/1/capitulo/2/     (formato antiguo)
    /href=["']([^"']*\/temporada\/(\d{1,2})\/capitulo\/(\d{1,4})\/?)[^"']*["']/gi,
    // /capitulo/<slug>-1x2/
    /href=["']([^"']*\/capitulo\/[^"']*?-(\d{1,2})x(\d{1,4})\/?)[^"']*["']/gi,
  ];
  for (const re of patterns) {
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) {
      // El grupo 1 es la URL; temporada/ episodio van después.
      push(m[1], m[2], m[3]);
    }
  }
  eps.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return eps;
}

/** Temporadas declaradas por el tema (`data-post` + `data-season`). */
function parseSeasonPosts(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /data-post=["'](\d+)["'][^>]*data-season=["'](\d+)["']|data-season=["'](\d+)["'][^>]*data-post=["'](\d+)["']/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const post = m[1] || m[4];
    const season = Number(m[2] || m[3]);
    if (!post || !season || seen.has(`${post}:${season}`)) continue;
    seen.add(`${post}:${season}`);
    out.push({ post, season });
  }
  return out;
}

function parseMeta(html, ref) {
  const s = String(html || '');
  const title = cleanTitle(
    (/(?:property|name)=["']og:title["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1]
    || (/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/i.exec(s) || [])[1]
    || ''
  ).replace(/\s+completa\s+en\s+hd.*$/i, '');
  const poster = absoluteUrl(
    (/(?:property|name)=["']og:image["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '',
    `${base()}/`
  ) || '';
  return {
    title,
    poster,
    kind: /\/serie\//i.test(normalizeRef(ref)) ? 'series' : 'movie',
    episodes: parseEpisodes(s),
    seasonPosts: parseSeasonPosts(s),
  };
}

/** Episodios de una temporada vía AJAX del tema (si la ficha no los pinta). */
async function fetchSeasonEpisodes(post, season, opts = {}) {
  const pageUrl = opts.pageUrl || `${base()}/`;
  try {
    const r = await postForm(`${base()}/wp-admin/admin-ajax.php`,
      `action=action_select_season&season=${encodeURIComponent(season)}&post=${encodeURIComponent(post)}`,
      { referer: pageUrl, timeoutMs: 12000, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    return parseEpisodes(String(r.text || ''));
  } catch (e) {
    log(KEY, `ajax temporada ${season} (post ${post}):`, e.message);
    return [];
  }
}

async function getMeta(ref, opts = {}) {
  const url = normalizeRef(ref);
  const key = `${KEY}:m:${url}`;
  const cached = metaCache.get(key);
  if (cached) return cached;
  const fetchPage = opts.fetchPage || getPageFallback;
  const page = await fetchPage(url, { timeoutMs: 14000, referer: `${base()}/` });
  const meta = { ...parseMeta(page.body, ref), url };

  // Si la ficha solo declara temporadas, se piden por AJAX (máximo 8, en serie).
  if (!meta.episodes.length && meta.seasonPosts.length) {
    const posts = meta.seasonPosts.slice(0, 8);
    for (const sp of posts) {
      // eslint-disable-next-line no-await-in-loop
      const eps = await fetchSeasonEpisodes(sp.post, sp.season, { pageUrl: url });
      if (eps.length) meta.episodes.push(...eps);
    }
    meta.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  }
  if (meta.title || meta.episodes.length) metaCache.set(key, meta);
  return meta;
}

// ---------------------------------------------------------------------------
// Reproductores
// ---------------------------------------------------------------------------

function parseOptionLabels(html) {
  const s = String(html || '');
  const out = [];
  const re = /OPCI[ÓO]N\s*(\d{1,2})\s*[-–:]?\s*(Latino|Castellano|VOSE|Subt[ií]tulado|Espa[ñn]ol)/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    out.push({ n: Number(m[1]), label: m[0], audio: audioFromLabel(m[2]) || '' });
  }
  return out;
}

/**
 * Embeds de la página. El tema pinta una pestaña por opción y dentro un
 * `<iframe src|data-src>` (normalmente `trembed`). Se aceptan también
 * `data-url`/`data-embed`, por si el tema cambia a carga diferida.
 */
function parsePlayers(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const options = parseOptionLabels(s);
  const out = [];
  const seen = new Set();
  const push = (raw, audio) => {
    const url = absoluteUrl(decodeHtml(String(raw || '').trim()), pageUrl || `${base()}/`);
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (SKIP_HOST.test(url) || isAdUrl(url)) return;
    if (hostOf(url) === hostOf(base())) return;
    const key = url.split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ url, audio: audio || 'Latino', server: prettyServer(hostOf(url)) });
  };

  // 1) iframes (visibles o diferidos)
  const frames = [];
  const re = /<iframe\b([^>]*)>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const src = (/\b(?:data-src|data-url|data-embed|src)=["']([^"']+)["']/i.exec(m[1]) || [])[1];
    if (src) frames.push(src);
  }
  // 2) atributos sueltos con el wrapper del reproductor
  for (const a of s.matchAll(/\bdata-(?:embed|player|url|src)=["']([^"']+)["']/gi)) frames.push(a[1]);
  // 3) URLs de trembed en cualquier parte del HTML/JS
  for (const a of s.matchAll(/https?:\/\/[^\s"'<>\\]*trembed[^\s"'<>\\]*/gi)) frames.push(a[0]);

  frames.forEach((src, i) => {
    // El orden de los iframes sigue al de las opciones (1ª = Latino…).
    const audio = (options[i] && options[i].audio) || '';
    push(src, audio);
  });

  return { players: out.slice(0, 8), options };
}

/**
 * Vídeo directo publicado por el sitio (`.mp4`, `.webm`…). Usa el extractor
 * compartido para leer también los URLs empaquetados o codificados en Base64.
 */
function parseDirectMedia(html, pageUrl = '') {
  return dm.collectMedia(dm.scanTexts(html), pageUrl || `${base()}/`, {
    formats: ['video'],
    limit: 6,
    skipHost: SKIP_HOST,
  }).map((hit) => hit.url);
}

/**
 * Plan B del extractor: abrir hasta 3 wrappers (`trembed` -> `fastream`) y
 * leer su HTML. Ahí puede aparecer un `.mp4` que el resolver HLS descarta.
 * Solo se usa cuando se pide `opts.deep` (CLI / `/extract`), no en el pipeline.
 */
async function scanPlayerPages(players, fetchPage, pageUrl, meta, diag) {
  const out = [];
  const list = (players || []).slice(0, 3);
  if (!list.length || typeof fetchPage !== 'function') return out;
  const pages = await pMap(list, async (p) => {
    try {
      const page = await withTimeout(
        fetchPage(p.url, { timeoutMs: 10000, referer: pageUrl }),
        11000,
        'player'
      );
      return page && page.body ? { player: p, url: page.url || p.url, body: page.body } : null;
    } catch (e) {
      diag.playerErrors = diag.playerErrors || [];
      diag.playerErrors.push(`${hostOf(p.url)}: ${e.message}`);
      return null;
    }
  }, 2);
  for (const page of pages) {
    if (!page) continue;
    diag.deepPages = (diag.deepPages || 0) + 1;
    const hits = dm.collectMedia(dm.scanTexts(page.body), page.url, { limit: 8, skipHost: SKIP_HOST });
    for (const hit of hits) {
      out.push(dm.mediaResult(hit, {
        ...meta,
        audio: page.player.audio || meta.audio,
        referer: page.url,
        headers: { Referer: page.url, Origin: `${base()}` },
      }));
    }
  }
  return out;
}

/** URL del episodio pedido (o de la ficha, en películas). */
function resolveTargetUrl(ref, meta, want = {}) {
  const url = normalizeRef(ref);
  if (want.movie) return url;
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Number(want.episode) || 1;
  const eps = (meta && meta.episodes) || [];
  const hit = eps.find((e) => e.season === season && e.episode === episode)
    || eps.find((e) => e.episode === episode)
    || null;
  if (hit) return hit.url;
  // Ficha de serie sin el episodio listado: se compone la URL del tema.
  if (/\/(pelicula|serie)\//i.test(url)) {
    const slug = (/\/(?:pelicula|serie)\/([a-z0-9-]+)/i.exec(url) || [])[1];
    if (slug) return `${base()}/capitulo/${slug}-temporada-${season}-capitulo-${episode}/`;
  }
  return url;
}

/**
 * @param {string} ref  URL de la ficha devuelta por `searchShows`
 * @param {object} want { movie, season, episode }
 * @param {object} opts { probe, fetchPage, meta }
 * @returns {Promise<Array>} HLS/MP4 + `.diag`
 */
async function getStreams(ref, want = {}, opts = {}) {
  const fetchPage = opts.fetchPage || getPageFallback;
  const diag = { site: KEY, ref: ref || null, want, page: null, players: 0, media: 0, hls: 0, reason: null };
  const meta = opts.meta || await getMeta(ref, opts).catch((e) => {
    diag.metaError = e.message;
    return { episodes: [], url: normalizeRef(ref) };
  });

  const targetUrl = resolveTargetUrl(ref, meta, want);
  if (!targetUrl) {
    diag.reason = 'sin ficha';
    return tagDiag([], diag);
  }
  const cacheKey = `${KEY}:st:${targetUrl}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  diag.page = targetUrl;
  let body = '';
  try {
    const page = await fetchPage(targetUrl, { timeoutMs: 15000, referer: meta.url || normalizeRef(ref) });
    body = page.body || '';
    diag.bytes = body.length;
    diag.finalUrl = page.url || targetUrl;
  } catch (e) {
    diag.pageError = e.message;
    log(KEY, `ficha ${targetUrl}:`, e.message);
    return tagDiag([], diag);
  }

  const pageUrl = diag.finalUrl || targetUrl;
  const out = [];
  const parsed = parsePlayers(body, pageUrl);
  diag.players = parsed.players.length;
  diag.options = parsed.options.map((o) => o.label);
  const defaultAudio = (parsed.options[0] && parsed.options[0].audio) || 'Latino';
  const mediaMeta = {
    source: SOURCE,
    audio: defaultAudio,
    referer: pageUrl,
    headers: { Referer: pageUrl, Origin: `${base()}` },
  };

  // 1) Extractor compartido: HLS + MP4 en el HTML, JS empaquetado, `atob`,
  //    `data-player-url` y claves `file:` del reproductor.
  const directHits = dm.collectMedia(dm.scanTexts(body), pageUrl, {
    limit: 12,
    skipHost: SKIP_HOST,
  });
  for (const hit of directHits) out.push(dm.mediaResult(hit, mediaMeta));
  diag.scanned = directHits.length;

  // 2) Si se pide extracción profunda, leer también el HTML de los wrappers
  //    (trembed/fastream): a veces solo ahí está el MP4.
  if (opts.deep) {
    out.push(...await scanPlayerPages(parsed.players, fetchPage, pageUrl, mediaMeta, diag));
  }

  // 3) Resolver general para los iframes de las opciones.
  if (parsed.players.length) {
    const list = await resolveEmbedList(
      parsed.players.map((p) => ({ url: p.url, server: p.server, referer: pageUrl, audio: p.audio })),
      { referer: pageUrl, concurrency: 3, budgetMs: 18000, probe: !!opts.probe }
    ).catch(() => []);
    if (opts.probe && list.diag) diag.resolve = list.diag;
    // `resolveEmbedList` devuelve el `audio` del embed que resolvió (si lo traía).
    const seen = new Set();
    for (const r of list) {
      if (!r || !r.url) continue;
      const key = String(r.url).toLowerCase().split('#')[0];
      if (seen.has(key)) continue;
      seen.add(key);
      const audio = r.audio || defaultAudio;
      out.push({
        ...r,
        kind: isHlsUrl(r.url) ? undefined : 'video',
        quality: r.quality || qualityFromUrl(r.url),
        audio,
        source: SOURCE,
        server: r.server || prettyServer(hostOf(r.url)),
        headers: r.headers || { Referer: pageUrl },
      });
    }
  }

  const results = dm.dedupeMedia(out);
  diag.hls = results.filter((r) => isHlsUrl(r.url)).length;
  diag.media = results.filter((r) => !isHlsUrl(r.url)).length;
  if (!results.length) diag.reason = 'sin reproductores en la ficha';
  tagDiag(results, diag);
  if (results.length) streamCache.set(cacheKey, results);
  return results;
}

module.exports = {
  SOURCE,
  KEY,
  base,
  normalizeRef,
  audioFromLabel,
  parseSearch,
  searchShows,
  parseEpisodes,
  parseSeasonPosts,
  parseMeta,
  fetchSeasonEpisodes,
  getMeta,
  parseOptionLabels,
  parsePlayers,
  parseDirectMedia,
  scanPlayerPages,
  resolveTargetUrl,
  getStreams,
  searchCache,
  metaCache,
  streamCache,
};
