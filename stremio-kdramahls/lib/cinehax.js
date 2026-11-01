'use strict';

/**
 * CineHax (https://cinehax.com) — proveedor directo por ID de TMDB.
 *
 * El catálogo del sitio está indexado por TMDB:
 *
 *   película  /watch/?type=movie&id=<tmdb>          -> /pelicula/<id>-<slug>/
 *   episodio  /watch/?type=tv&id=<tmdb>&season=S&episode=E
 *                                                  -> /serie/<id>-<slug>/temporada-S/episodio-E/
 *
 * La ficha trae seis botones `data-url` (UNLIMPLAY, MOVIEMASTER, VIDEOAPI,
 * TUKIPLAY, FACILITOPLAY y el propio enlace de la ficha). Cada uno es un
 * reproductor que, directamente o a través de un iframe de vimeos.net,
 * termina en un master .m3u8. Los dos players que mejor responden desde un
 * hosting (videoapp.mov y videoapi.la) se construyen también a partir del ID,
 * así que si el HTML cambia o la ficha está caída sigue habiendo candidatos.
 *
 * No busca por título cuando Cinemeta aporta `tmdbId`; el buscador `/buscar/`
 * queda como plan B para títulos sin ese dato.
 */

const { getPageFallback } = require('./http');
const { resolveEmbedList } = require('./resolvers');
const { Cache } = require('./cache');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, normText, isHlsUrl,
  qualityFromUrl, prettyServer, log, tagDiag,
} = require('./util');

const SOURCE = 'CineHax';
const KEY = 'chx';
const streamCache = new Cache(10 * 60 * 1000, 200);

function base() {
  return String(process.env.CINEHAX_BASE || 'https://cinehax.com').replace(/\/+$/, '');
}

/** Ruta del player "videoapi" según tipo y episodio. */
function playerPath({ tmdbId, movie, season, episode }) {
  const id = String(tmdbId || '').replace(/\D/g, '');
  if (!id) return '';
  return movie
    ? `movie/${id}`
    : `tv/${id}/${Math.max(1, Number(season) || 1)}/${Math.max(1, Number(episode) || 1)}`;
}

/** URL de la ficha (redirige a /pelicula/… o /serie/…/temporada-N/episodio-E/). */
function watchUrl(opts = {}) {
  const id = String(opts.tmdbId || '').replace(/\D/g, '');
  if (!id) return '';
  const type = opts.movie ? 'movie' : 'tv';
  const q = opts.movie
    ? `type=movie&id=${id}`
    : `type=tv&id=${id}&season=${Math.max(1, Number(opts.season) || 1)}&episode=${Math.max(1, Number(opts.episode) || 1)}`;
  return `${base()}/watch/?${q}`;
}

/**
 * Players que se pueden construir solo con el ID de TMDB. Se añaden a los
 * botones de la ficha para no depender de que el markup siga igual.
 */
function fallbackPlayers(opts = {}) {
  const p = playerPath(opts);
  if (!p) return [];
  return [
    { url: `https://videoapp.mov/e/${p}`, server: 'VideoApp' },
    { url: `https://videoapi.la/e/${p}?autoplay=1`, server: 'VideoAPI' },
    { url: `https://api.moviemaster.lat/e/${p}?skin=minimal&autoplay=1`, server: 'MovieMaster' },
  ];
}

function cleanUrl(raw, pageUrl) {
  const u = decodeHtml(String(raw || '')).trim().replace(/\\\//g, '/');
  return absoluteUrl(u, pageUrl || `${base()}/`) || '';
}

const SKIP_HOST = /(youtube|youtu\.be|facebook|twitter|whatsapp|telegram|doubleclick|google)/i;

/**
 * Servidores de la ficha: botones `data-url` + el iframe principal.
 * Se descarta el enlace a la propia ficha y los trailers.
 */
function parseServers(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const ownHost = hostOf(base());
  const out = [];
  const seen = new Set();
  const push = (raw, server) => {
    const url = cleanUrl(raw, pageUrl);
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (seen.has(url)) return;
    const h = hostOf(url);
    if (!h || h === ownHost || SKIP_HOST.test(url)) return;
    seen.add(url);
    out.push({ url, server: server || prettyServer(h), referer: pageUrl || `${base()}/` });
  };

  let m;
  // El contenido del botón puede pasar de 400 caracteres (iconos, etiquetas de
  // idioma…), así que se captura solo la etiqueta de apertura y el texto se
  // lee aparte, sin exigir que `</button>` quepa en el regex.
  const btnRe = /<button\b[^>]*\bdata-url=["']([^"']+)["'][^>]*>/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = btnRe.exec(s)) !== null) {
    const tag = m[0];
    const dataLabel = (/\bdata-label=["']([^"']*)["']/i.exec(tag) || [])[1];
    const end = s.toLowerCase().indexOf('</button>', m.index + tag.length);
    const inner = end > 0 ? s.slice(m.index + tag.length, end) : '';
    const text = stripTags(inner).replace(/no disponible/gi, '').trim().slice(0, 40);
    push(m[1], dataLabel || text || undefined);
  }
  // El reproductor activo suele estar solo en el iframe (data-src diferido).
  const frameRe = /<iframe\b[^>]*\b(?:data-src|src)=["']([^"']+)["'][^>]*>/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = frameRe.exec(s)) !== null) push(m[1]);
  return out;
}

/** Buscador HTML `/buscar/?q=` -> tarjetas con el ID de TMDB en la URL. */
function parseSearch(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const re = /<a\b[^>]*href=["']([^"']*\/(?:pelicula|serie)\/(\d+)-([^/"']+)\/?)["'][^>]*>([\s\S]{0,900}?)<\/a>/gi;
  const out = [];
  const seen = new Set();
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const url = cleanUrl(m[1], pageUrl || `${base()}/`);
    const id = m[2];
    if (seen.has(id)) continue;
    seen.add(id);
    const inner = m[4];
    const alt = /<img\b[^>]*\balt=["']([^"']*)["']/i.exec(inner);
    const title = stripTags(decodeHtml((alt && alt[1]) || inner)).trim().slice(0, 120);
    const year = (/<(?:span|p|div)[^>]*>\s*((?:19|20)\d{2})\s*</i.exec(inner) || [])[1]
      || (/\b((?:19|20)\d{2})\b/.exec(stripTags(inner)) || [])[1];
    out.push({
      tmdbId: id,
      kind: /\/serie\//i.test(m[1]) ? 'series' : 'movie',
      title: title || m[3].replace(/-/g, ' '),
      year: year ? Number(year) : null,
      ref: `${/\/serie\//i.test(m[1]) ? 'serie' : 'pelicula'}:${id}`,
      poster: (/<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(inner) || [])[1] || '',
    });
  }
  return out.slice(0, 30);
}

async function searchShows(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const url = `${base()}/buscar/?q=${encodeURIComponent(q)}`;
  const page = await getPageFallback(url, {
    timeoutMs: 12000, referer: `${base()}/`, headers: opts.headers || {},
  });
  return parseSearch(page.body, page.url || url);
}

/** Plan B: sin tmdbId, elegir la ficha que mejor cuadra con el título. */
function pickByTitle(hits, title, movie) {
  const want = normText(title || '');
  const list = (hits || []).filter((h) => movie == null || (movie ? h.kind === 'movie' : h.kind === 'series'));
  if (!list.length) return null;
  return list.find((h) => normText(h.title) === want)
    || list.find((h) => want && normText(h.title).includes(want))
    || list[0];
}

/**
 * @param {object} opts
 * @param {string} [opts.tmdbId] ID de TMDB (de Cinemeta)
 * @param {boolean} [opts.movie]
 * @param {number} [opts.season]
 * @param {number} [opts.episode]
 * @param {string} [opts.title]  título para el plan B sin tmdbId
 * @param {boolean} [opts.probe]
 * @returns {Promise<Array>} streams HLS (nunca rechaza)
 */
async function getStreams(opts = {}) {
  const movie = !!opts.movie;
  const season = Math.max(1, Number(opts.season) || 1);
  const episode = Math.max(1, Number(opts.episode) || 1);
  let tmdbId = String(opts.tmdbId || '').replace(/\D/g, '');
  const diag = { site: KEY, tmdbId, movie, season: movie ? null : season, episode: movie ? null : episode, page: null, servers: 0, hls: 0, reason: null };

  if (!tmdbId && opts.title) {
    try {
      const hits = await searchShows(opts.title);
      const hit = pickByTitle(hits, opts.title, movie);
      if (hit) {
        tmdbId = hit.tmdbId;
        diag.search = { hits: hits.length, picked: hit.title, tmdbId };
      }
    } catch (e) {
      diag.searchError = e.message;
      log(KEY, `búsqueda "${opts.title}":`, e.message);
    }
  }
  if (!tmdbId) {
    diag.reason = 'sin ID de TMDB (Cinemeta no lo aporta y el buscador no encontró la ficha)';
    return tagDiag([], diag);
  }
  diag.tmdbId = tmdbId;
  const W = { tmdbId, movie, season, episode };
  const cacheKey = `${KEY}:${tmdbId}:${movie ? 'm' : `${season}x${episode}`}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  const url = watchUrl(W);
  diag.page = url;
  let servers = [];
  try {
    const page = await getPageFallback(url, { timeoutMs: 14000, referer: `${base()}/` });
    diag.finalUrl = page.url || url;
    diag.bytes = (page.body || '').length;
    servers = parseServers(page.body, page.url || url);
  } catch (e) {
    diag.pageError = e.message;
    log(KEY, `ficha ${url}:`, e.message);
  }

  // Los players construidos por ID se suman si su host no apareció en la ficha.
  const known = new Set(servers.map((s) => hostOf(s.url)));
  for (const p of fallbackPlayers(W)) {
    if (known.has(hostOf(p.url))) continue;
    known.add(hostOf(p.url));
    servers.push({ ...p, referer: `${base()}/` });
  }
  diag.servers = servers.length;
  if (!servers.length) {
    diag.reason = 'sin reproductores en la ficha';
    return tagDiag([], diag);
  }

  const list = await resolveEmbedList(servers.slice(0, 8), {
    referer: url,
    concurrency: 3,
    budgetMs: 20000,
    probe: !!opts.probe,
    serverHintFn: (e) => e.server || prettyServer(hostOf(e.url)),
  }).catch(() => []);
  if (opts.probe && list.diag) diag.resolve = list.diag;

  // El mismo master puede llegar con el host en mayúsculas (URL directa) y en
  // minúsculas (escaneo del HTML): dedupe sin distinguir mayúsculas.
  const seenHls = new Set();
  const out = list
    .filter((r) => {
      if (!r || !isHlsUrl(r.url)) return false;
      const key = String(r.url).toLowerCase().split('#')[0];
      if (seenHls.has(key)) return false;
      seenHls.add(key);
      return true;
    })
    .map((r) => ({
      ...r,
      quality: r.quality || qualityFromUrl(r.url),
      source: SOURCE,
      audio: r.audio || 'Latino',
      server: r.server || prettyServer(hostOf(r.url)),
      headers: r.headers || { Referer: `${base()}/` },
    }));
  diag.hls = out.length;
  tagDiag(out, diag);
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  KEY,
  base,
  playerPath,
  watchUrl,
  fallbackPlayers,
  parseServers,
  parseSearch,
  searchShows,
  pickByTitle,
  getStreams,
  streamCache,
};
