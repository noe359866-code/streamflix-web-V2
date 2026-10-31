'use strict';

/**
 * AsiaLiveAction (https://asialiveaction.com)
 * - Ficha serie: /tv/<tmdbId>t<temporada>-<slug>-sub-espanol/
 * - Episodio: /e/<n>/<tmdbId>t<temporada>/<codigo>/  (el código NO es el nº;
 *   el número sale del texto del enlace "Episodio N" en la ficha)
 * - Búsqueda WP: /?s=<q>
 * - La página de episodio trae `var allVideos = {...}` + iframes.
 *
 * Solo se indexan series (/tv/). HLS-only estricto.
 */

const { getPage } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbed, collectM3u8, unpackAll, parseJwTracks, iframeSrcs, classify } = require('./resolvers');
const {
  stripTags, absoluteUrl, hostOf, pMap,
  langOf, prettyServer, isHlsUrl, qualityFromUrl, DESKTOP_UA, log, tagDiag,
} = require('./util');

const BASE = 'https://asialiveaction.com';
const SOURCE = 'AsiaLiveAction';

const metaCache = new Cache(30 * 60 * 1000, 300);
const searchCache = new Cache(10 * 60 * 1000, 200);
const epUrlCache = new Cache(30 * 60 * 1000, 2000); // `${id}t${s}:${ep}` -> url

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

/** Enlaces /tv/<id>t<s>-<slug>/ en un HTML (búsqueda, home, recomendados). */
function parseTvAnchors(html) {
  const out = [];
  const seen = new Set();
  const src = String(html || '');
  const re = /<a\b[^>]*href=["']([^"']*\/tv\/(\d+)t(\d+)-([a-z0-9\-]+)\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const key = `${m[2]}t${m[3]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const inner = m[5] || '';
    const imgAlt = (/<img\b[^>]*\balt=["']([^"']+)["']/i.exec(inner) || [])[1];
    const imgSrc = (/<img\b[^>]*\b(?:data-src|src)=["']([^"']+)["']/i.exec(inner) || [])[1];
    const text = stripTags(inner);
    const title = stripTags(imgAlt || '') || text.split('\n')[0].slice(0, 120) || `TMDB ${m[2]}`;
    out.push({
      tmdbId: m[2],
      season: Number(m[3]),
      slug: m[4],
      detailPath: m[1],
      title: title.replace(/^(TV|Serie)\s+/i, '').trim() || title,
      poster: imgSrc && /tmdb|asialiveaction/i.test(imgSrc) ? absoluteUrl(imgSrc, BASE + '/') : undefined,
    });
    if (out.length >= 40) break;
  }
  return out;
}

/** En la ficha: /e/<n>/<id>t<s>/<cod>/ + "Episodio N" -> mapa nº->url. */
function parseEpisodeAnchors(html, tmdbId, season) {
  const out = new Map();
  const src = String(html || '');
  const id = String(tmdbId);
  const s = Number(season);
  const re = new RegExp(
    `<a\\b[^>]*href=["']([^"']*\\/e\\/\\d+\\/${id}t${s}\\/[^"\\/]+\\/?)["'][^>]*>([\\s\\S]*?)<\\/a>`,
    'gi'
  );
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const text = stripTags(m[2]);
    const num = /(?:episodio|cap[íi]tulo|ep\.?)\s*0*(\d{1,3})/i.exec(text);
    if (!num) continue;
    const n = Number(num[1]);
    if (!out.has(n)) {
      const abs = absoluteUrl(m[1], BASE + '/');
      if (abs) out.set(n, abs);
    }
  }
  return [...out.entries()].map(([n, url]) => ({ n, url })).sort((a, b) => a.n - b.n);
}

/** `var allVideos = {...}` -> URLs de embeds (sin ejecutar JS). */
function parseAllVideos(html, base) {
  const src = String(html || '');
  const match = /\b(?:var|let|const)\s+allVideos\s*=\s*/.exec(src);
  if (!match) return [];
  let start = match.index + match[0].length;
  if (src[start] !== '{') return [];
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < src.length && i < start + 500000; i++) {
    const ch = src[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) { end = i + 1; break; }
  }
  if (end < 0) return [];
  try {
    const data = JSON.parse(src.slice(start, end));
    const out = [];
    for (const key of Object.keys(data)) {
      const rows = data[key];
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const raw = Array.isArray(row) ? row[1] : (row && (row[1] ?? row.url ?? row.src ?? row.embed));
        const u = typeof raw === 'string' ? absoluteUrl(raw, base) : null;
        if (u && /^https?:\/\//i.test(u) && !out.includes(u)) out.push(u);
        if (out.length >= 8) return out;
      }
    }
    return out;
  } catch (_) {
    return [];
  }
}

function parseMetaBasics(html) {
  const s = String(html || '');
  const og = (re) => ((re.exec(s) || [])[1] || '').trim();
  let title = stripTags(decodeEntities(og(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i)));
  if (!title) title = stripTags((/<title>([^<]*)/i.exec(s) || [])[1] || '');
  title = title.replace(/^[▷▶]+\s*/, '').replace(/\s*[–\-|]\s*Asia Live Action.*$/i, '').replace(/\s*Ver Online.*$/i, '').trim();
  let overview = stripTags(decodeEntities(og(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i)));
  if (!overview) overview = stripTags(decodeEntities(og(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i)));
  const poster = absoluteUrl(decodeEntities(og(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i)), BASE + '/') || undefined;
  // Backdrop: primera imagen tmdb panorámica grande
  let backdrop;
  const reImg = /https?:\/\/(?:image\.tmdb\.org|www\.themoviedb\.org)\/t\/p\/(w1920[^"'\s]*|w1280[^"'\s]*|original[^"'\s]*)/gi;
  const bm = reImg.exec(s);
  if (bm) backdrop = `https://${bm[0].split('://')[1]}`;
  const year = ((/navegacion\/\?estreno[^>]*>(\d{4})/i.exec(s) || /\((\d{4})\)/.exec(title) || [])[1]) || '';
  return { title, overview, poster, backdrop, year };
}

function decodeEntities(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// ---------------------------------------------------------------------------
// Búsqueda (solo series)
// ---------------------------------------------------------------------------

async function searchShows(q) {
  const query = String(q || '').trim();
  if (query.length < 2) return [];
  return searchCache.getOrSet(`ala:search:${query.toLowerCase()}`, async () => {
    const page = await getPage(`${BASE}/?s=${encodeURIComponent(query)}`, { referer: BASE + '/', timeoutMs: 15000 });
    return parseTvAnchors(page.body).slice(0, 10);
  });
}

/** Localiza la ficha exacta por TMDB id + temporada (fallback si cambia el slug). */
async function locateDetail(tmdbId, season, slugHint) {
  const s = Number(season);
  const tried = new Set();
  const candidates = [];
  if (slugHint) candidates.push(`${BASE}/tv/${tmdbId}t${s}-${slugHint}/`);
  candidates.push(`${BASE}/?s=${encodeURIComponent(String(tmdbId))}`);

  for (const url of candidates) {
    if (tried.has(url)) continue;
    tried.add(url);
    try {
      // eslint-disable-next-line no-await-in-loop
      const p = await getPage(url, { referer: BASE + '/', timeoutMs: 12000 });
      // ¿Es ya la ficha? (contiene enlaces /e/ del mismo idt s)
      const eps = parseEpisodeAnchors(p.body, tmdbId, s);
      if (eps.length) return { url: p.url, html: p.body, eps };
      // ¿Es búsqueda? busca el anchor exacto
      const tvs = parseTvAnchors(p.body).filter((t) => t.tmdbId === String(tmdbId) && t.season === s);
      if (tvs.length) {
        const detailUrl = absoluteUrl(tvs[0].detailPath, BASE + '/');
        if (detailUrl && !tried.has(detailUrl)) {
          // eslint-disable-next-line no-await-in-loop
          const d = await getPage(detailUrl, { referer: p.url, timeoutMs: 12000 });
          const eps2 = parseEpisodeAnchors(d.body, tmdbId, s);
          if (eps2.length) return { url: d.url, html: d.body, eps: eps2 };
          return { url: d.url, html: d.body, eps: eps2 };
        }
      }
      if (p.url.includes(`/tv/${tmdbId}t${s}-`)) return { url: p.url, html: p.body, eps };
    } catch (e) {
      log(SOURCE, 'locate falló:', url, '-', e.message);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ficha
// ---------------------------------------------------------------------------

async function getMeta(tmdbId, season, slug) {
  const key = `ala:meta:${tmdbId}t${season}`;
  return metaCache.getOrSet(key, async () => {
    const found = await locateDetail(tmdbId, season, slug);
    if (!found || !found.eps.length) throw new Error(`Sin episodios ALA ${tmdbId} t${season}`);
    const basics = parseMetaBasics(found.html);
    if (!basics.title) basics.title = `TMDB ${tmdbId}`;

    for (const c of found.eps) epUrlCache.set(`${tmdbId}t${season}:${c.n}`, c.url);

    const s = Number(season);
    const audio = langOf(`${slug || ''} ${basics.title}`);
    const videos = found.eps.map((c) => ({
      id: `kd:ala:${tmdbId}:${s}:${slug || 'x'}:${c.n}`,
      title: `Episodio ${c.n}`,
      season: s,
      episode: c.n,
      thumbnail: basics.backdrop,
      released: basics.year ? `${basics.year}-01-01` : undefined,
    }));

    return {
      id: `kd:ala:${tmdbId}:${s}:${slug || 'x'}`,
      type: 'series',
      name: basics.title,
      poster: basics.poster,
      posterShape: 'poster',
      background: basics.backdrop,
      description: `${audio} · Fuente: ${SOURCE}\n\n${basics.overview || 'Sin sinopsis.'}`,
      genres: ['K-Drama', 'Dorama'],
      releaseInfo: basics.year || '',
      videos,
    };
  });
}

// ---------------------------------------------------------------------------
// Streams HLS (hasta 2 niveles de embeds)
// ---------------------------------------------------------------------------

async function getStreams(tmdbId, season, slug, episode, opts = {}) {
  const ep = Number(episode);
  const s = Number(season);
  const cacheKey = `${tmdbId}t${s}:${ep}`;
  let epUrl = epUrlCache.get(cacheKey);
  if (!epUrl) {
    const found = await locateDetail(tmdbId, s, slug);
    if (!found) throw new Error('Ficha no encontrada');
    for (const c of found.eps) epUrlCache.set(`${tmdbId}t${s}:${c.n}`, c.url);
    epUrl = epUrlCache.get(cacheKey);
  }
  if (!epUrl) throw new Error(`Episodio ${ep} no encontrado`);

  const diag = { page: epUrl, directMedia: false, embeds: 0, hls: 0, reason: null };
  const page = await getPage(epUrl, { referer: BASE + '/', timeoutMs: 15000 });
  if (page.directMedia) {
    diag.directMedia = true;
    diag.hls = isHlsUrl(page.url) ? 1 : 0;
    if (!diag.hls) diag.reason = 'el episodio apunta a un vídeo que no es HLS';
    return isHlsUrl(page.url) ? tagDiag([{
      url: page.url, quality: qualityFromUrl(page.url),
      headers: { 'User-Agent': DESKTOP_UA, Referer: epUrl },
      subtitles: [], server: 'Directo', audio: langOf(slug || ''), source: SOURCE, episode: ep,
    }], diag) : tagDiag([], diag);
  }
  const html = page.body || '';

  // Nivel 0: allVideos + iframes
  const l0 = [
    ...parseAllVideos(html, page.url),
    ...iframeSrcs(html, page.url),
  ].filter((u, i, a) => a.indexOf(u) === i).slice(0, 8);

  diag.embeds = l0.length;
  diag.traces = [];
  const deadline = Date.now() + 24000;
  const found = [];
  const seen = new Set();

  const consider = (r, serverHint) => {
    if (r && isHlsUrl(r.url) && !seen.has(r.url)) {
      seen.add(r.url);
      found.push({ ...r, server: serverHint || r.server });
    }
  };

  // Resuelve L0; si un embed genérico no da HLS, baja a sus iframes (L1)
  await pMap(l0, async (embed) => {
    if (Date.now() > deadline) return;
    if (isHlsUrl(embed)) {
      consider({ url: embed, quality: qualityFromUrl(embed), headers: { 'User-Agent': DESKTOP_UA, Referer: page.url }, subtitles: [], server: 'Directo' });
      return;
    }
    const kind = classify(hostOf(embed));
    if (kind === 'skip') return;
    try {
      const trace = opts.probe ? { url: embed } : null;
      if (trace) diag.traces.push(trace);
      const r = await resolveEmbed(embed, { referer: page.url, depth: 0, trace });
      if (r) { consider(r); return; }
    } catch (_) {}
    // Nivel 1 manual para wrappers desconocidos
    if (Date.now() > deadline) return;
    if (kind === 'generic' || kind === 'voe') {
      try {
        const p1 = await getPage(embed, { referer: page.url, timeoutMs: 10000 });
        if (p1.directMedia) {
          if (isHlsUrl(p1.url)) consider({ url: p1.url, quality: qualityFromUrl(p1.url), headers: { 'User-Agent': DESKTOP_UA, Referer: p1.referer || page.url }, subtitles: [], server: prettyServer(embed) });
          return;
        }
        const texts = [p1.body || '', ...unpackAll(p1.body || '')];
        for (const t of texts) {
          const urls = collectM3u8(t, p1.url);
          if (urls.length) {
            consider({ url: urls[0], quality: qualityFromUrl(urls[0]), headers: { 'User-Agent': DESKTOP_UA, Referer: p1.url }, subtitles: [], server: prettyServer(embed) });
            return;
          }
        }
        const l1 = iframeSrcs(p1.body || '', p1.url).filter((u) => u !== embed).slice(0, 3);
        for (const f of l1) {
          if (Date.now() > deadline) return;
          try {
            // eslint-disable-next-line no-await-in-loop
            const r2 = await resolveEmbed(f, { referer: p1.url, depth: 0 });
            if (r2) consider(r2, prettyServer(embed));
          } catch (_) {}
        }
      } catch (_) {}
    }
  }, 3);

  const audio = langOf(slug || '');
  diag.resolve = diag.traces.length ? diag.traces : null;
  delete diag.traces;
  diag.hls = found.length;
  if (!found.length) {
    diag.reason = l0.length
      ? 'los embeds no devolvieron .m3u8'
      : 'la página del episodio no trae embeds';
  }
  return tagDiag(found.map((r) => ({ ...r, audio, source: SOURCE, episode: ep })), diag);
}

module.exports = {
  BASE,
  SOURCE,
  parseTvAnchors,
  parseEpisodeAnchors,
  parseAllVideos,
  parseMetaBasics,
  searchShows,
  getMeta,
  getStreams,
};
