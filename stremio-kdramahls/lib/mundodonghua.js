'use strict';

/**
 * Mundo Donghua (https://www.mundodonghua.com) — donghua (animación china) en
 * español: series, películas, OVAs y especiales.
 *
 * Rutas (PHP propio, HTML renderizado en servidor):
 *
 *   buscador   /busquedas/?donghua=<texto>   -> devuelve TODO el catálogo
 *   ficha      /donghua/<slug>               -> li.md-episode-item[data-ep]
 *   episodio   /ver/<slug>/<n>               -> pestañas de servidores
 *   película   /ver/<slug>/1                 (misma estructura; 1 capítulo)
 *
 * El buscador del sitio IGNORA el texto y devuelve el catálogo entero
 * (~650 fichas, ~550 KB), así que se descarga una vez y se filtra en memoria
 * (caché de 15 min). Es más barato que 3 búsquedas por título y siempre acierta
 * con los títulos que no coinciden exactamente.
 *
 * Reproductores: cada pestaña (`button.md-server-tab#<nombre>_tab`) añade por
 * JavaScript un `<iframe>`, y ese código va empaquetado con el packer de Dean
 * Edwards. En vez de ejecutarlo se desempaca con `unpackAll()` y se saca el
 * `src`, así que no hace falta navegador. Los servidores son de la familia
 * StreamWish/VOE y `resolvers.js` los convierte en `.m3u8`. El reproductor por
 * defecto del sitio ("Asura") es un player propio sin URL: no se puede abrir
 * desde Stremio y simplemente no aparece.
 *
 * Cualquier enlace directo (`.mp4`, `.webm`…) que publique la página también se
 * entrega: Stremio lo reproduce sin proxy.
 */

const { getPageFallback } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList, unpackAll } = require('./resolvers');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl, isAdUrl,
  qualityFromUrl, prettyServer, log, tagDiag,
} = require('./util');

const SOURCE = 'MundoDonghua';
const KEY = 'mdh';

function base() {
  return String(process.env.MUNDODONGHUA_BASE || 'https://www.mundodonghua.com').replace(/\/+$/, '');
}

const catalogueCache = new Cache(15 * 60 * 1000, 4);
const metaCache = new Cache(30 * 60 * 1000, 300);
const streamCache = new Cache(10 * 60 * 1000, 200);

/** Hosts de anuncios/analítica que nunca son reproductores. */
const SKIP_HOST = /(google|gstatic|doubleclick|googletagmanager|google-analytics|facebook|twitter|telegram|whatsapp|instagram|tiktok|cloudflare|cdn-cgi|histats|disqus|yandex|adservice|popads|propellerads)/i;

/** Extensiones de vídeo que Stremio reproduce de forma nativa. */
const DIRECT_MEDIA = /\.(?:mp4|m4v|mkv|webm|mov)(?:[?#]|$)/i;

function cleanTitle(raw) {
  let t = decodeHtml(String(raw || '')).trim();
  t = stripTags(t).replace(/\s+/g, ' ').trim();
  // "Ver X Online ..." y sufijos del tema
  t = t.replace(/^ver\s+/i, '').split(/\s+online\b/i)[0].trim();
  return t.slice(0, 140);
}

// ---------------------------------------------------------------------------
// Buscador (catálogo completo)
// ---------------------------------------------------------------------------

/**
 * Tarjetas del catálogo: `<div class="md-card">` con un `<a href="/donghua/<slug>">`,
 * la carátula (`data-src`/`src`) y el título en `.md-card-title` (o en el `alt`).
 * La etiqueta de tipo ("Donghua", "Película", "OVA", "Especial") va dentro de la
 * misma tarjeta y sirve para distinguir películas de series.
 */
function parseCatalogue(html, pageUrl = '') {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const re = /<a\b([^>]*)>([\s\S]{0,2500}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const attrs = m[1] || '';
    const hrefM = /\bhref=["']?([^"'\s>]+)["']?/i.exec(attrs);
    if (!hrefM) continue;
    const raw = hrefM[1].replace(/&amp;/g, '&');
    if (!/\/donghua\//i.test(raw)) continue;
    const url = absoluteUrl(raw, pageUrl || `${base()}/`);
    if (!url || hostOf(url) !== hostOf(base())) continue;
    const path = (() => { try { return new URL(url).pathname; } catch (_) { return ''; } })();
    const slug = (path.split('/').filter(Boolean).pop() || '').replace(/\.html?$/i, '');
    if (!slug || seen.has(slug)) continue;
    const inner = m[2] || '';
    const title = cleanTitle(
      (/class=["'][^"']*md-card-title[^"']*["'][^>]*>([\s\S]{0,200}?)<\//i.exec(inner) || [])[1]
      || (/<img\b[^>]*\balt=["']([^"']+)["']/i.exec(inner) || [])[1]
      || (/\btitle=["']([^"']+)["']/i.exec(attrs) || [])[1]
      || ''
    ) || slug.replace(/-/g, ' ');
    if (!title) continue;
    // Carátula: lazyload (`data-src`) tiene prioridad sobre el placeholder.
    let poster = '';
    for (const img of inner.matchAll(/<img\b[^>]*>/gi)) {
      for (const a of img[0].matchAll(/\b(?:data-src|data-lazy-src|src)=["']?([^"'\s>]+)["']?/gi)) {
        if (/^data:/i.test(a[1])) continue;
        if (!/\.(?:jpe?g|png|webp|avif)(?:[?#]|$)/i.test(a[1])) continue;
        poster = absoluteUrl(a[1], url) || '';
      }
    }
    const badges = stripTags(inner);
    const kind = /\bpel[ií]culas?\b|\bpeli\b/i.test(badges) ? 'movie' : 'series';
    const year = (/\b((?:19|20)\d{2})\b/.exec(badges) || [])[1];
    seen.add(slug);
    out.push({
      title,
      ref: slug,
      slug,
      url,
      poster,
      kind,
      year: year ? Number(year) : null,
    });
  }
  return out;
}

/** Puntuación simple de coincidencia por tokens (el sitio no busca de verdad). */
function scoreTitle(title, query) {
  const t = String(title || '').toLowerCase();
  const q = String(query || '').toLowerCase().trim();
  if (!t || !q) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  if (t.includes(q)) return 60;
  const tokens = q.split(/\s+/).filter((w) => w.length > 2);
  if (!tokens.length) return 0;
  const hits = tokens.filter((w) => t.includes(w)).length;
  return hits === tokens.length ? 40 : (hits ? 20 * (hits / tokens.length) : 0);
}

async function loadCatalogue(opts = {}) {
  const fetchPage = opts.fetchPage || getPageFallback;
  const cached = catalogueCache.get(`${KEY}:all`);
  if (cached) return cached;
  const url = `${base()}/busquedas/?donghua=`;
  const page = await fetchPage(url, { timeoutMs: 15000, referer: `${base()}/` });
  const list = parseCatalogue(page.body, page.url || url);
  if (list.length) catalogueCache.set(`${KEY}:all`, list);
  return list;
}

async function searchShows(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const all = await loadCatalogue(opts);
  return all
    .map((c) => ({ ...c, score: scoreTitle(c.title, q) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title)))
    .slice(0, 20)
    .map(({ score, ...c }) => c);
}

// ---------------------------------------------------------------------------
// Ficha
// ---------------------------------------------------------------------------

function detailUrl(ref) {
  const r = String(ref || '');
  if (/^https?:\/\//i.test(r)) return r;
  return `${base()}/donghua/${r.replace(/^\/+|\/+$/g, '')}`;
}

/**
 * Episodios de la ficha: `li.md-episode-item[data-ep]` con un `<a href="/ver/…">`.
 * `data-ep` manda; si falta, el número sale de la URL.
 */
function parseEpisodes(html, ref) {
  const s = String(html || '');
  const slug = String(ref || '').replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '').split('/').pop();
  const eps = [];
  const seen = new Set();
  const push = (url, number) => {
    const abs = absoluteUrl(url, `${base()}/`);
    if (!abs || !Number.isFinite(number) || number <= 0) return;
    const key = abs.split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    eps.push({ season: 1, episode: Number(number), url: abs });
  };

  const liRe = /<li\b([^>]*)>([\s\S]{0,800}?)<\/li>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = liRe.exec(s)) !== null) {
    const attrs = m[1] || '';
    if (!/md-episode-item/i.test(attrs)) continue;
    const inner = m[2] || '';
    const href = (/<a\b[^>]*\bhref=["']?([^"'\s>]+)["']?/i.exec(inner) || [])[1];
    const dataEp = (/\bdata-ep=["']?([\d.]+)["']?/i.exec(attrs) || [])[1];
    const urlNum = href && (new RegExp(`/ver/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([\\d.]+)`, 'i').exec(href) || [])[1];
    push(href, Number(dataEp || urlNum));
  }

  // Respaldo: cualquier enlace /ver/<slug>/<n> de la ficha.
  if (!eps.length) {
    const re = new RegExp(`/ver/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([\\d.]+)`, 'gi');
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[0], Number(m[1]));
  }
  eps.sort((a, b) => a.episode - b.episode);
  return eps;
}

function parseMeta(html, ref) {
  const s = String(html || '');
  const title = cleanTitle(
    (/(?:property|name)=["']og:title["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1]
    || (/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/i.exec(s) || [])[1]
    || ''
  ).replace(/\s*[-–|]\s*Mundo\s*Donghua.*$/i, '');
  const poster = absoluteUrl(
    (/(?:property|name)=["']og:image["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '',
    `${base()}/`
  ) || '';
  const episodes = parseEpisodes(s, ref);
  const typeText = stripTags((/Tipo:<\/[^>]+>\s*([^<]{2,40})/i.exec(s) || [])[1] || '');
  return {
    title,
    poster,
    kind: /pel[ií]cula/i.test(typeText) ? 'movie' : 'series',
    episodes,
  };
}

async function getMeta(ref, opts = {}) {
  const url = detailUrl(ref);
  const key = `${KEY}:m:${url}`;
  const cached = metaCache.get(key);
  if (cached) return cached;
  const fetchPage = opts.fetchPage || getPageFallback;
  const page = await fetchPage(url, { timeoutMs: 14000, referer: `${base()}/` });
  const meta = { ...parseMeta(page.body, ref), url };
  if (meta.episodes.length || meta.title) metaCache.set(key, meta);
  return meta;
}

// ---------------------------------------------------------------------------
// Reproductores
// ---------------------------------------------------------------------------

/**
 * Servidores del episodio.
 *
 * Cada pestaña viene empaquetada así (espaciado variable):
 *
 *   $("#asura_tab").on("click", …)   // <button id="asura_tab">Asura <span>ADS</span>
 *   …eval(function(p,a,c,k,e,d){…}('…',62,123,'…'.split('|')))…
 *
 * Al desempacar aparece el `<iframe src="https://host/e/…">`. Se asocian la
 * etiqueta de la pestaña y su `src`, y se descartan anuncios.
 */
function parseServers(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const labels = new Map();
  const btnRe = /<button\b([^>]*)>([\s\S]{0,300}?)<\/button>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = btnRe.exec(s)) !== null) {
    const attrs = m[1] || '';
    const id = (/\bid=["']([\w-]+)_tab["']/i.exec(attrs) || [])[1]
      || (/\bdata-target=["']#?([\w-]+)_tab["']/i.exec(attrs) || [])[1];
    if (!id) continue;
    // La pestaña lleva un <span> de aviso ("ADS"): fuera.
    const label = stripTags(String(m[2] || '').replace(/<span\b[\s\S]*?<\/span>/gi, ''));
    labels.set(id, label || id);
  }

  const out = [];
  const seen = new Set();
  const push = (raw, label) => {
    const url = absoluteUrl(String(raw || '').trim(), pageUrl || `${base()}/`);
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (SKIP_HOST.test(url) || isAdUrl(url)) return;
    // Iframes del propio sitio (comentarios, "ver más"…) no son reproductores.
    if (hostOf(url) === hostOf(base())) return;
    const key = url.split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ url, server: String(label || '').trim() || prettyServer(hostOf(url)) });
  };

  // 1) Bloques empaquetados: #<nombre>_tab + <iframe src>
  for (const block of unpackAll(s)) {
    const name = (/#([\w-]+)_tab/.exec(block) || [])[1];
    const iframeRe = /<iframe\b[^>]*\b(?:data-src|src)=["']([^"']+)["']/gi;
    let f;
    // eslint-disable-next-line no-cond-assign
    while ((f = iframeRe.exec(block)) !== null) push(f[1], labels.get(name) || name || '');
  }

  // 2) Iframes visibles (por si el sitio deja de empaquetar el bloque)
  const iframeRe = /<iframe\b([^>]*)>/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = iframeRe.exec(s)) !== null) {
    const src = (/\b(?:data-src|src)=["']([^"']+)["']/i.exec(m[1]) || [])[1];
    if (src) push(src, '');
  }

  return out.slice(0, 12);
}

/** Enlaces de vídeo directos (MP4/WebM…) publicados en la página. */
function parseDirectMedia(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const url = absoluteUrl(String(raw || '').trim().replace(/["'\\]+$/, ''), pageUrl || `${base()}/`);
    if (!url || !DIRECT_MEDIA.test(url)) return;
    if (SKIP_HOST.test(url) || isAdUrl(url) || hostOf(url) === hostOf(base())) return;
    const key = url.split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push(url);
  };
  const patterns = [
    /<(?:source|video)\b[^>]*\bsrc=["']([^"']+)["']/gi,
    /\b(?:file|src|url)\s*[:=]\s*["']([^"']+\.(?:mp4|m4v|mkv|webm|mov)[^"']*)["']/gi,
    /https?:\/\/[^\s"'<>\\]+\.(?:mp4|m4v|mkv|webm|mov)(?:[?#][^\s"'<>\\]*)?/gi,
  ];
  for (const re of patterns) {
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1] || m[0]);
  }
  return out.slice(0, 6);
}

/** Elige el episodio pedido; en películas usa el primer capítulo. */
function pickEpisode(meta, want = {}) {
  const eps = (meta && meta.episodes) || [];
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Number(want.episode) || 1;
  if (want.movie) return eps[0] || null;
  return eps.find((e) => e.season === season && e.episode === episode)
    || eps.find((e) => e.episode === episode)
    || null;
}

/**
 * @param {string} ref  slug o URL de la ficha (`/donghua/<slug>`)
 * @param {object} want { movie, season, episode }
 * @param {object} opts { probe, fetchPage } (fetchPage se inyecta en tests)
 * @returns {Promise<Array>} HLS (o MP4 directos) + `.diag`
 */
async function getStreams(ref, want = {}, opts = {}) {
  const fetchPage = opts.fetchPage || getPageFallback;
  const diag = { site: KEY, ref: ref || null, want, page: null, servers: 0, media: 0, hls: 0, reason: null };
  const meta = opts.meta || await getMeta(ref, opts).catch((e) => {
    diag.metaError = e.message;
    return { episodes: [], url: detailUrl(ref) };
  });

  let ep = pickEpisode(meta, want);
  if (!ep) {
    // URL determinista galería aparte: si la ficha no lista el episodio se prueba
    // igualmente (el sitio suele publicarlo unas horas antes de pintarlo).
    const slug = String(ref || '').replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '').split('/').pop();
    const number = want.movie ? 1 : (Number(want.episode) || 1);
    if (slug && /^[a-z0-9-]+$/i.test(slug)) {
      ep = { season: 1, episode: number, url: `${base()}/ver/${slug}/${number}` };
      diag.composedEpisode = true;
    }
  }
  if (!ep || !ep.url) {
    diag.reason = 'episodio no listado';
    return tagDiag([], diag);
  }

  const cacheKey = `${KEY}:st:${ep.url}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  diag.page = ep.url;
  let body = '';
  try {
    const page = await fetchPage(ep.url, { timeoutMs: 15000, referer: meta.url || detailUrl(ref) });
    body = page.body || '';
    diag.bytes = body.length;
    diag.finalUrl = page.url || ep.url;
  } catch (e) {
    diag.pageError = e.message;
    log(KEY, `episodio ${ep.url}:`, e.message);
    return tagDiag([], diag);
  }

  const pageUrl = diag.finalUrl || ep.url;
  const out = [];

  // 1) Enlaces directos publicados por la página (MP4/WebM): Stremio los abre
  //    con su reproductor nativo, así que se entregan tal cual.
  for (const url of parseDirectMedia(body, pageUrl)) {
    out.push({
      kind: 'video',
      url,
      quality: qualityFromUrl(url),
      audio: 'Sub Español',
      source: SOURCE,
      server: prettyServer(hostOf(url)),
      headers: { Referer: `${base()}/` },
    });
  }
  diag.media = out.length;

  // 2) Servidores embebidos -> .m3u8
  const servers = parseServers(body, pageUrl);
  diag.servers = servers.length;
  if (servers.length) {
    const list = await resolveEmbedList(
      servers.map((s) => ({ url: s.url, server: s.server, referer: pageUrl })),
      { referer: pageUrl, concurrency: 3, budgetMs: 16000, probe: !!opts.probe }
    ).catch(() => []);
    if (opts.probe && list.diag) diag.resolve = list.diag;
    const seen = new Set();
    for (const r of list) {
      if (!r || !r.url) continue;
      const key = String(r.url).toLowerCase().split('#')[0];
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ...r,
        kind: isHlsUrl(r.url) ? undefined : 'video',
        quality: r.quality || qualityFromUrl(r.url),
        audio: 'Sub Español',
        source: SOURCE,
        server: r.server || prettyServer(hostOf(r.url)),
        headers: r.headers || { Referer: pageUrl },
      });
    }
  }

  diag.hls = out.filter((r) => isHlsUrl(r.url)).length;
  tagDiag(out, diag);
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  KEY,
  base,
  detailUrl,
  cleanTitle,
  scoreTitle,
  parseCatalogue,
  loadCatalogue,
  searchShows,
  parseEpisodes,
  parseMeta,
  getMeta,
  parseServers,
  parseDirectMedia,
  pickEpisode,
  getStreams,
  streamCache,
  catalogueCache,
  metaCache,
};
