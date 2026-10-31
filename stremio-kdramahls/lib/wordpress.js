'use strict';

/**
 * Adaptador para webs de doramas sobre WordPress.
 *
 * No comparten plantilla exacta, así que en vez de un parser por web se usa
 * una configuración por sitio (rutas + patrones) y una extracción de embeds
 * deliberadamente amplia: iframes, `data-*`, JSON embebido, enlaces a
 * reproductores conocidos y endpoints de descarga que redirigen al host.
 *
 *   tudorama.com        búsqueda /?s=   ficha /serie/<slug>/        cap /ver/<slug>-s<S>x<E>/
 *   doramasflix.beer    búsqueda /?s=   ficha /series/<slug>/       cap /episodios/<slug>-<S>x<EE>/
 *
 * En doramasflix.beer el slug de la ficha lleva el año ("tigers-sniff-the-rose-2026")
 * pero las URLs de episodio no ("tigers-sniff-the-rose-1x01").
 */

const { getPage } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const {
  stripTags, absoluteUrl, hostOf, pMap, decodeHtml,
  langOf, log, tagDiag,
} = require('./util');

const SITES = [
  {
    key: 'tdr',
    label: 'TuDorama',
    base: 'https://tudorama.com',
    searchPath: '/?s={q}',
    detailPath: '/serie/{slug}/',
    seriesRe: /\/serie\/([a-z0-9][a-z0-9-]*)\/?/gi,
    episodePaths: ['/ver/{slug}-s{S}x{E}/', '/ver/{slug}-s{S}x{E}'],
    episodeRe: /\/ver\/([a-z0-9][a-z0-9-]*?)-s(\d{1,2})x(\d{1,3})\/?/gi,
  },
  {
    key: 'dfb',
    label: 'DoramasFlix.beer',
    base: 'https://doramasflix.beer',
    searchPath: '/?s={q}',
    detailPath: '/series/{slug}/',
    seriesRe: /\/series\/([a-z0-9][a-z0-9-]*)\/?/gi,
    episodePaths: ['/episodios/{slug}-{S}x{E2}/', '/episodios/{slug}-{S}x{E}/'],
    episodeRe: /\/episodios\/([a-z0-9][a-z0-9-]*?)-(\d{1,2})x(\d{1,3})\/?/gi,
    stripYearInEpisode: true,
  },
];

const ENABLED = process.env.WP_SITES
  ? String(process.env.WP_SITES).split(',').map((x) => x.trim()).filter(Boolean)
  : SITES.map((s) => s.key);
const ACTIVE_SITES = SITES.filter((s) => ENABLED.includes(s.key));

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const epUrlCache = new Cache(30 * 60 * 1000, 500);

// Hosts que son reproductores: si aparecen como enlace suelto, son candidatos.
const PLAYER_HOSTS = /(filemoon|earnvids|streamhg|streamwish|vidhide|voe\.|ok\.ru|okru|uqload|luluvdo|lulustream|doodstream|dood\.|mixdrop|byse|streamtape|streamsilk|listeamed|playerwish|sbembed|embedshortener|dailymotion|vimeo|yourupload|mp4upload|upstream|vidmoly|vinovo|streamsb)/i;

function siteOf(key) {
  return SITES.find((s) => s.key === key) || SITES[0];
}

function cleanSlug(slug) {
  return String(slug || '').toLowerCase().replace(/^\/+|\/+$/g, '');
}

/** Slug del episodio: en .beer se quita el año final de la ficha. */
function episodeSlug(site, slug) {
  const s = cleanSlug(slug);
  return site && site.stripYearInEpisode ? s.replace(/-(19|20)\d{2}$/, '') : s;
}

function fillTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

/** Resultados del buscador: enlaces a fichas + texto del enlace. */
function parseSearchResults(html, site = SITES[0]) {
  const out = [];
  const seen = new Set();
  const s = String(html || '');
  const re = new RegExp(site.seriesRe.source, 'gi');
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null && out.length < 24) {
    const raw = m[1];
    if (!raw || raw.length < 2) continue;
    const slug = cleanSlug(raw);
    if (seen.has(slug)) continue;
    // Título: <h3> cercano, texto del ancla o, si no hay nada, el slug
    const start = Math.max(0, m.index - 300);
    const around = s.slice(start, m.index + m[0].length + 400);
    const text = stripTags((/<h3[^>]*>([\s\S]{2,160}?)<\/h3>/i.exec(around) || [])[1] || '')
      || stripTags((/<a\b[^>]*>[\s\S]{0,400}?<\/a>/i.exec(s.slice(m.index - 200, m.index + 600)) || [])[0] || '')
      || '';
    seen.add(slug);
    out.push({ slug, title: decodeHtml(text || slug.replace(/-/g, ' ')) });
  }
  return out;
}

/** Año y temporada/episodios disponibles en una ficha. */
function parseDetail(html, site = SITES[0]) {
  const s = String(html || '');
  const h1 = stripTags((/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(s) || [])[1]);
  const og = (/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i.exec(s) || [])[1];
  const title = decodeHtml((h1 || og || '').replace(/\s*[»|·-]\s*(TuDorama|DoramasFlix).*$/i, '')).trim();
  const yearM = /(?:Año|Estreno|Year)[^0-9]{0,20}((?:19|20)\d{2})/i.exec(s)
    || /(?:19|20)\d{2}/.exec(title)
    || /"datePublished"\s*:\s*"((?:19|20)\d{2})/i.exec(s);
  const year = yearM ? Number((yearM[1] || yearM[0]).slice(0, 4)) : null;
  const poster = absoluteUrl(
    decodeHtml((/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i.exec(s) || [])[1] || ''),
    site.base + '/'
  );
  const eps = [];
  const re = new RegExp(site.episodeRe.source, 'gi');
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const season = Number(m[2]);
    const episode = Number(m[3]);
    if (season >= 0 && season < 30 && episode > 0 && episode < 500) eps.push({ season, episode, url: absoluteUrl(m[0], site.base + '/') });
  }

  // Muchas fichas solo enlazan parte del listado: si declaran el total, se
  // completa la temporada 1 (los capítulos que no existan darán 0 streams).
  const declared = /(\d{1,3})\s*(?:Episodios|Episodes|Capítulos)/i.exec(s);
  if (declared && eps.every((x) => x.season === 1)) {
    const total = Math.min(Number(declared[1]) || 0, 300);
    if (total > eps.length) {
      const have = new Set(eps.map((x) => x.episode));
      for (let i = 1; i <= total; i++) {
        if (!have.has(i)) eps.push({ season: 1, episode: i, url: null });
      }
      eps.sort((a, b) => a.episode - b.episode);
    }
  }
  return { title, year, poster, episodes: eps };
}

/**
 * Candidatos a embed de una página de episodio.
 * Devuelve [{ url, via }] sin duplicados.
 */
function extractEmbeds(html, pageUrl = '') {
  // Muchas webs meten las URLs dentro de strings de JS: https:\/\/host\/ruta
  const s = String(html || '').replace(/\\\//g, '/').replace(/\\"/g, '"');
  const out = [];
  const seen = new Set();
  const push = (raw, via) => {
    let u = String(raw || '').trim().replace(/\\\//g, '/').replace(/^&quot;|&quot;$/g, '');
    if (!u || !/^https?:\/\//i.test(u)) return;
    u = absoluteUrl(u, pageUrl) || u;
    if (seen.has(u)) return;
    if (/google|gstatic|facebook|twitter|telegram|whatsapp|doubleclick|googletagmanager/i.test(u)) return;
    seen.add(u);
    out.push({ url: u, via });
  };

  // 1) iframes / video / source
  for (const re of [
    /<iframe\b[^>]*\bsrc=["']([^"']+)/gi,
    /<(?:video|source)\b[^>]*\bsrc=["']([^"']+)/gi,
  ]) {
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1], 'tag');
  }

  // 2) atributos data-* con URL
  {
    const re = /data-(?:player|url|src|video|iframe|embed|link|file|source)=["']([^"']+)["']/gi;
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1], 'data');
  }

  // 3) JSON embebido
  {
    const re = /["'](?:link|url|file|src|embed|iframe)["']\s*:\s*["'](https?:[^"']+)["']/gi;
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1], 'json');
  }

  // 4) Cualquier URL absoluta a un reproductor conocido
  {
    const re = /https?:\/\/[^\s"'<>\\]+/gi;
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) {
      if (PLAYER_HOSTS.test(m[0])) push(m[0].replace(/[),.;]+$/, ''), 'known');
    }
  }

  // 5) Endpoints de descarga que redirigen al host (cdn.*/download-N.php?id=)
  {
    const re = /https?:\/\/[^\s"'<>\\]*\/download(?:-\d+)?\.php\?id=[A-Za-z0-9_-]+/gi;
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[0], 'download');
  }

  return out.slice(0, 14);
}

// ---------------------------------------------------------------------------
// Acceso al sitio
// ---------------------------------------------------------------------------

async function searchShows(q, site = SITES[0]) {
  const query = String(q || '').trim();
  if (query.length < 2) return [];
  return searchCache.getOrSet(`wp:search:${site.key}:${query.toLowerCase()}`, async () => {
    const url = site.base + fillTemplate(site.searchPath, { q: encodeURIComponent(query) });
    const page = await getPage(url, { referer: site.base + '/', timeoutMs: 12000 });
    return parseSearchResults(page.body, site).slice(0, 12);
  });
}

async function getMeta(slug, site = SITES[0]) {
  return metaCache.getOrSet(`wp:meta:${site.key}:${slug}`, async () => {
    const url = site.base + fillTemplate(site.detailPath, { slug: cleanSlug(slug) });
    const page = await getPage(url, { referer: site.base + '/', timeoutMs: 15000 });
    const info = parseDetail(page.body, site);
    if (!info.episodes.length) throw new Error(`${site.label}: sin episodios en ${url}`);
    for (const ep of info.episodes) {
      if (ep.url) epUrlCache.set(`wp:url:${site.key}:${cleanSlug(slug)}:${ep.season}x${ep.episode}`, ep.url);
    }
    const videos = info.episodes.map((ep) => ({
      id: `${site.key}:${slug}:${ep.season}:${ep.episode}`,
      title: `T${ep.season} E${ep.episode}`,
      season: ep.season,
      episode: ep.episode,
    }));
    return { name: info.title || cleanSlug(slug), year: info.year, poster: info.poster, videos };
  });
}

async function getStreams(slug, season, episode, opts = {}) {
  const site = opts.site || SITES[0];
  const S = Number(season);
  const E = Number(episode);
  const epSlug = episodeSlug(site, slug);
  const vars = { slug: epSlug, S, E, E2: String(E).padStart(2, '0') };
  const candidates = [];
  const add = (u) => { if (u && !candidates.includes(u)) candidates.push(u); };
  add(epUrlCache.get(`wp:url:${site.key}:${cleanSlug(slug)}:${S}x${E}`));
  for (const tpl of site.episodePaths) add(site.base + fillTemplate(tpl, vars));

  let page = null;
  let lastErr = null;
  for (const u of candidates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      page = await getPage(u, { referer: site.base + '/', timeoutMs: 15000 });
      if (/<iframe|data-player|download(?:-\d+)?\.php\?id=|player/i.test(page.body)) break;
    } catch (e) {
      lastErr = e;
      page = null;
    }
  }
  if (!page) throw lastErr || new Error(`${site.label}: episodio no encontrado`);

  const embeds = extractEmbeds(page.body, page.url);
  const diag = {
    site: site.key,
    page: page.url,
    tried: candidates,
    pageChars: (page.body || '').length,
    embeds: embeds.length,
    via: embeds.map((e) => e.via).filter((v, i, a) => a.indexOf(v) === i),
    hls: 0,
    reason: null,
  };
  if (!embeds.length) {
    diag.reason = 'la página del episodio no trae embeds reconocibles';
    return tagDiag([], diag);
  }

  const resolved = await resolveEmbedList(embeds, {
    referer: page.url, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  diag.resolve = resolved && resolved.diag ? resolved.diag : null;
  diag.hls = resolved.length;
  if (!resolved.length) diag.reason = 'los embeds no devolvieron .m3u8';

  const audio = langOf(`${slug} ${epSlug}`);
  const found = resolved.map((r) => ({
    ...r, audio, source: site.label, slug, episode: E,
  }));
  log(site.label, `${slug} ${S}x${E}:`, `${found.length} HLS`);
  return tagDiag(found, diag);
}

/** Fuente independiente por sitio, con el mismo interfaz que usa el pipeline. */
function createSource(site) {
  return {
    key: `wp-${site.key}`,
    label: site.label,
    site,
    searchShows: (q) => searchShows(q, site),
    getMeta: (slug) => getMeta(slug, site),
    getStreams: (slug, season, episode, opts = {}) => getStreams(slug, season, episode, { ...opts, site }),
  };
}

module.exports = {
  SITES,
  ACTIVE_SITES,
  siteOf,
  cleanSlug,
  episodeSlug,
  fillTemplate,
  parseSearchResults,
  parseDetail,
  extractEmbeds,
  searchShows,
  getMeta,
  getStreams,
  createSource,
  pMap,
};
