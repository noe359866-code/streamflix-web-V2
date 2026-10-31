'use strict';

/**
 * Familia "doramasgo" (Next.js + API GraphQL): un mismo motor para varios
 * espejos que comparten plantilla pero cambian de rutas.
 *
 *   doramasflix.co   ficha /doramas/<slug>          capítulo /capitulos/<slug>-SxE
 *   doramasflix.in   ficha /doramas-online/<slug>   capítulo /episodios/<slug>-SxE
 *   doramasia.com    ficha /doramas/<slug>          capítulo /capitulos/<slug>-SxE
 *
 * - Temporada: /temporadas/<slug>-<s>
 * - Embeds: <iframe> + __NEXT_DATA__ (apolloState server.json.link) y, cada vez
 *   más, wrappers embedshortener.co con la URL real dentro de un JWT.
 *
 * Solo se indexan doramas (no películas) y en búsqueda se filtran
 * los que son claramente de otro país (fail-open si no se sabe).
 */

const { getPage, postJson } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const {
  stripTags, absoluteUrl, hostOf, pMap,
  langOf, prettyServer, log, tagDiag,
} = require('./util');

const MIRRORS = [
  {
    key: 'dfx',
    label: 'DoramasFlix',
    base: 'https://doramasflix.co',
    detailPath: '/doramas/',
    episodePaths: ['/capitulos/', '/episodios/'],
  },
  {
    key: 'dfi',
    label: 'DoramasFlix.in',
    base: 'https://doramasflix.in',
    detailPath: '/doramas-online/',
    episodePaths: ['/episodios/', '/capitulos/'],
  },
  {
    key: 'dsa',
    label: 'Doramasia',
    base: 'https://doramasia.com',
    detailPath: '/doramas/',
    episodePaths: ['/capitulos/', '/episodios/'],
  },
];

// DFX_MIRRORS=dfx,dfi,dsa permite activar/desactivar espejos sin tocar código.
const ENABLED = process.env.DFX_MIRRORS
  ? String(process.env.DFX_MIRRORS).split(',').map((x) => x.trim()).filter(Boolean)
  : MIRRORS.map((m) => m.key);
const ACTIVE_MIRRORS = MIRRORS.filter((m) => ENABLED.includes(m.key));

const BASES = ACTIVE_MIRRORS.map((m) => m.base);
const API = process.env.DFX_API || 'https://doramasflix-api.dracot16.workers.dev/';
const SOURCE = MIRRORS[0].label;
const PRIMARY = MIRRORS[0];

const metaCache = new Cache(30 * 60 * 1000, 300);
const epUrlCache = new Cache(30 * 60 * 1000, 500); // `${slug}:${SxE}` -> URL real
const searchCache = new Cache(10 * 60 * 1000, 200);
const baseState = new Map(); // base -> { ok, at }

/** ¿Responde bien el espejo? Cachea el resultado 30 min. */
async function alive(mirror) {
  const cached = baseState.get(mirror.base);
  if (cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.ok;
  let ok = false;
  try {
    const p = await getPage(mirror.base + '/', { timeoutMs: 6000 });
    ok = p.status === 200 && /doramas(flix|ia)|com\.asiapp/i.test(p.body);
  } catch (e) {
    log(mirror.label, 'base caída:', mirror.base, '-', e.message);
  }
  baseState.set(mirror.base, { ok, at: Date.now() });
  return ok;
}

/** Devuelve la base del espejo si está viva (o null). */
async function base(mirror = PRIMARY) {
  return (await alive(mirror)) ? mirror.base : null;
}

/** Primer espejo vivo (compatibilidad). */
async function anyBase() {
  for (const m of ACTIVE_MIRRORS) {
    // eslint-disable-next-line no-await-in-loop
    if (await alive(m)) return m.base;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Búsqueda (GraphQL)
// ---------------------------------------------------------------------------

const SEARCH_QUERY = `query searchAll($input: String!) {
  searchDorama(input: $input, limit: 32) { _id slug name name_es __typename }
  searchMovie(input: $input, limit: 32) { _id name name_es slug __typename }
}`;

async function searchApi(q) {
  const r = await postJson(API, {
    operationName: 'searchAll',
    variables: { input: String(q).replace(/[+]/g, ' ') },
    query: SEARCH_QUERY,
  }, { referer: BASES[0] + '/', timeoutMs: 12000 });
  const d = r.json && r.json.data;
  const doramas = (d && Array.isArray(d.searchDorama) ? d.searchDorama : [])
    .filter((x) => x && x.slug)
    .map((x) => ({ slug: String(x.slug), name: x.name_es || x.name || String(x.slug), type: 'dorama' }));
  return doramas;
}

/** Fallback si la API cae: busca enlaces /doramas/ en páginas del sitio. */
async function searchSiteFallback(q, mirror = PRIMARY) {
  const b = await base(mirror);
  if (!b) return [];
  const paths = [`/buscar?q=${encodeURIComponent(q)}`, `/search?q=${encodeURIComponent(q)}`, `/?s=${encodeURIComponent(q)}`];
  for (const p of paths) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const page = await getPage(b + p, { referer: b + '/', timeoutMs: 10000 });
      const hits = [];
      const seen = new Set();
      const detail = mirror.detailPath.replace(/\//g, '\/');
      const re = new RegExp(`${detail}([a-z0-9][a-z0-9\\-]*)`, 'gi');
      let m;
      // eslint-disable-next-line no-cond-assign
      while ((m = re.exec(page.body)) !== null && hits.length < 12) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        hits.push({ slug: m[1], name: m[1].replace(/-/g, ' '), type: 'dorama' });
      }
      if (hits.length) return hits;
    } catch (_) {}
  }
  return [];
}

// ---------------------------------------------------------------------------
// País (filtro K-Drama)
// ---------------------------------------------------------------------------

/** Devuelve 'KR' | 'OTHER' | 'UNKNOWN'. */
function countryOf(html) {
  const s = String(html || '');
  // Insignia de país: >CHINA<, >COREA DEL SUR< ...
  const badge = />\s*(COREA(?:\s*DEL\s*SUR)?|CHINA|JAP[ÓO]N|TAILANDIA|TAIW[ÁA]N)\s*</i.exec(s);
  if (badge) {
    return /^COREA/i.test(badge[1]) ? 'KR' : 'OTHER';
  }
  // Texto FAQ: "Es un dorama de China del año..."
  const faq = /dorama de ([A-Za-zÁÉÍÓÚÑáéíóúñ ]+?) del a[ñn]o/i.exec(s);
  if (faq) {
    return /corea/i.test(faq[1]) ? 'KR' : 'OTHER';
  }
  // JSON embebido: "country":"Corea del Sur" / "pais":...
  const js = /"(?:country|pais|pa[íi]s|origin_country)"\s*:\s*"([^"]+)"/i.exec(s);
  if (js) {
    if (/corea|korea|KR\b/i.test(js[1])) return 'KR';
    if (/china|jap[óo]n|japan|tailandia|thailand|taiw[áa]n/i.test(js[1])) return 'OTHER';
  }
  return 'UNKNOWN';
}

function countryName(html) {
  const s = String(html || '');
  const badge = />\s*(COREA(?:\s*DEL\s*SUR)?|CHINA|JAP[ÓO]N|TAILANDIA|TAIW[ÁA]N)\s*</i.exec(s);
  if (badge) return badge[1].trim();
  const faq = /dorama de ([A-Za-zÁÉÍÓÚÑáéíóúñ ]+?) del a[ñn]o/i.exec(s);
  if (faq) return faq[1].trim();
  return '';
}

// ---------------------------------------------------------------------------
// Ficha
// ---------------------------------------------------------------------------

function extractNextData(html) {
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(String(html || ''));
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (_) {
    return { __raw: m[1] };
  }
}

/** Rastrea enlaces /episodios/<slug>-SxE en texto/JSON. */
function scanEpisodeLinks(text, slug) {
  const out = new Map(); // `${s}x${e}` -> true
  const re = /\/(?:capitulos|episodios)\/([a-z0-9][a-z0-9\-]*)-(\d{1,2})x(\d{1,3})/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(text || ''))) !== null) {
    if (slug && m[1].toLowerCase() !== String(slug).toLowerCase()) continue;
    out.set(`${Number(m[2])}x${Number(m[3])}`, { s: Number(m[2]), e: Number(m[3]) });
  }
  return [...out.values()];
}

/** Map `SxE` -> ruta real del enlace (/episodios/slug-SxE). */
function scanEpisodeUrls(text, slug) {
  const out = new Map();
  const re = /\/(?:[a-z]{2}\/)?(?:capitulos|episodios)\/([a-z0-9][a-z0-9\-]*)-(\d{1,2})x(\d{1,3})(\/?)/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(text || ''))) !== null) {
    if (slug && m[1].toLowerCase() !== String(slug).toLowerCase()) continue;
    const key = `${Number(m[2])}x${Number(m[3])}`;
    if (!out.has(key)) out.set(key, m[0]);
  }
  return out;
}

function scanSeasonLinks(text, slug) {
  const out = new Set();
  const re = /\/temporadas\/([a-z0-9][a-z0-9\-]*)-(\d{1,2})(?![0-9])/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(text || ''))) !== null) {
    if (slug && m[1].toLowerCase() !== String(slug).toLowerCase()) continue;
    const s = Number(m[2]);
    if (s >= 1 && s <= 30) out.add(s);
  }
  return [...out].sort((a, b) => a - b);
}

function unwrapNextImages(html) {
  const posters = [];
  const re = /\/_next\/image\?url=([^"&\s]+)/g;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(html || ''))) !== null) {
    try {
      const u = decodeURIComponent(m[1]);
      if (/^https?:\/\/image\.tmdb\.org\//i.test(u)) posters.push(u);
    } catch (_) {}
  }
  return [...new Set(posters)];
}

function pickArt(images) {
  let poster;
  let backdrop;
  for (const u of images) {
    const w = (/\/t\/p\/(w\d+|original)\//.exec(u) || [])[1] || '';
    const n = w.startsWith('w') ? Number(w.slice(1)) : 2000;
    if (!poster && n <= 500) poster = u;
    if (!backdrop && n >= 780) backdrop = u;
  }
  if (!poster) poster = images.find((u) => /\/t\/p\/(w342|w500|w185)\//.test(u)) || images[0];
  if (!backdrop) backdrop = images.find((u) => /\/t\/p\/(w1280|original|w780)\//.test(u));
  return { poster, backdrop };
}

function parseTitle(html, slug) {
  const s = String(html || '');
  const og = (/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i.exec(s) || [])[1];
  let t = stripTags(og || ((/<title>([^<]*)/i.exec(s) || [])[1] || ''));
  const m = /ver dorama (.+?) online/i.exec(t);
  if (m) t = m[1].trim();
  t = t.split('►')[0].split('|')[0].trim();
  return t || String(slug).replace(/-/g, ' ');
}

function parseSynopsis(html) {
  const s = String(html || '');
  const og = (/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i.exec(s) || [])[1];
  if (og && og.length > 20) return stripTags(og);
  const meta = (/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i.exec(s) || [])[1];
  if (meta) return stripTags(meta);
  return '';
}

function parseGenres(html) {
  const out = [];
  const re = /\/generos\/[a-z0-9\-]+"[^>]*>([^<]{2,40})<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(html || ''))) !== null && out.length < 6) {
    const g = stripTags(m[1]);
    if (g && !out.includes(g)) out.push(g);
  }
  return out;
}

function parseYear(html) {
  const s = String(html || '');
  const faq = /del a[ñn]o (\d{4})/i.exec(s);
  if (faq) return faq[1];
  const js = /"year"\s*:\s*(\d{4})/.exec(s);
  if (js) return js[1];
  const rel = /"release_date"\s*:\s*"(\d{4})/.exec(s);
  if (rel) return rel[1];
  return '';
}

async function getMeta(slug, opts = {}) {
  const mirror = opts.mirror || PRIMARY;
  return metaCache.getOrSet(`dfx:meta:${mirror.key}:${slug}`, async () => {
    const b = await base(mirror);
    if (!b) throw new Error(`${mirror.label}: espejo caído`);
    const detailUrl = `${b}${mirror.detailPath}${slug}`;
    const page = await getPage(detailUrl, { referer: b + '/', timeoutMs: 15000 });
    const html = page.body;

    const next = extractNextData(html);
    const haystack = (next && next.__raw ? next.__raw : JSON.stringify(next || {})) + '\n' + html;

    let eps = scanEpisodeLinks(haystack, slug);
    if (!eps.length) {
      // Plan B: páginas de temporada
      const seasons = scanSeasonLinks(haystack, slug).slice(0, 6);
      const seasonList = seasons.length ? seasons : [1];
      // eslint-disable-next-line no-await-in-loop
      const perSeason = await pMap(seasonList, async (sn) => {
        try {
          const tp = await getPage(`${b}/temporadas/${slug}-${sn}`, { referer: detailUrl, timeoutMs: 12000 });
          return scanEpisodeLinks(tp.body, slug).filter((x) => x.s === sn);
        } catch (_) {
          return [];
        }
      }, 3);
      eps = perSeason.flat();
    }
    if (!eps.length) {
      // Plan C: "40 Episodios" -> asume T1 1..N (los no emitidos dan 0 streams)
      const count = />\s*(\d{1,3})\s*episodios\s*</i.exec(html) || /"total_episodes"\s*:\s*(\d{1,3})/i.exec(html);
      const n = count ? Math.min(Number(count[1]), 120) : 0;
      if (n > 0) eps = Array.from({ length: n }, (_, i) => ({ s: 1, e: i + 1 }));
    }
    // La ficha suele enlazar solo los primeros capítulos (lazy/paginado):
    // si declara más, se completan T1 hasta el total (los no emitidos dan 0).
    const declared = />\s*(\d{1,3})\s*episodios\s*</i.exec(html)
      || /"total_episodes"\s*:\s*(\d{1,3})/i.exec(html)
      || /(\d{1,3})\s*Episodios\b/i.exec(html);
    if (declared) {
      const total = Math.min(Number(declared[1]) || 0, 200);
      if (total > eps.length && eps.every((x) => x.s === 1)) {
        const have = new Set(eps.map((x) => x.e));
        for (let i = 1; i <= total; i++) if (!have.has(i)) eps.push({ s: 1, e: i });
        eps.sort((a, b) => a.e - b.e);
      }
    }
    if (!eps.length) throw new Error(`Sin episodios: ${slug}`);

    // Guardar las URLs reales de los episodios que aparezcan enlazados
    for (const [k, path] of scanEpisodeUrls(haystack, slug)) {
      epUrlCache.set(`dfxurl:${mirror.key}:${slug}:${k}`, absoluteUrl(path, detailUrl) || `${b}${path}`);
    }

    const bySeason = new Map();
    for (const x of eps) {
      if (!bySeason.has(x.s)) bySeason.set(x.s, new Set());
      bySeason.get(x.s).add(x.e);
    }

    const { poster, backdrop } = pickArt(unwrapNextImages(html));
    const title = parseTitle(html, slug);
    const year = parseYear(html);
    const genres = parseGenres(html);
    const cc = countryOf(html);
    const ccName = countryName(html);
    if (cc === 'KR' && !genres.includes('K-Drama')) genres.unshift('K-Drama');
    const audio = langOf(`${slug} ${title}`);

    const videos = [];
    for (const [s, set] of [...bySeason.entries()].sort((a, b) => a[0] - b[0])) {
      for (const e of [...set].sort((a, b) => a - b)) {
        videos.push({
          id: `kd:dfx:${slug}:${s}:${e}`,
          title: bySeason.size > 1 ? `T${s} E${e}` : `Episodio ${e}`,
          season: s,
          episode: e,
          thumbnail: backdrop,
          released: year ? `${year}-01-01` : undefined,
        });
      }
    }

    return {
      id: `kd:dfx:${slug}`,
      type: 'series',
      name: title,
      poster,
      posterShape: 'poster',
      background: backdrop,
      description: `${audio} · Fuente: ${mirror.label}${ccName ? ` · ${ccName}` : ''}\n\n${parseSynopsis(html) || 'Sin sinopsis.'}`,
      genres,
      releaseInfo: year || '',
      videos,
      _country: cc,
    };
  });
}

async function searchShows(q, opts = {}) {
  const mirror = opts.mirror || PRIMARY;
  const query = String(q || '').trim();
  if (query.length < 2) return [];
  return searchCache.getOrSet(`dfx:search:${mirror.key}:${query.toLowerCase()}`, async () => {
    let hits = [];
    try {
      hits = await searchApi(query);
    } catch (e) {
      log(SOURCE, 'API GraphQL falló, usando sitio:', e.message);
    }
    // La API puede responder 200 con data vacía (o caída): si no hay nada,
    // se intenta el buscador del propio sitio.
    if (!Array.isArray(hits) || !hits.length) {
      try {
        hits = await searchSiteFallback(query, mirror);
      } catch (e) {
        log(mirror.label, 'buscador del sitio falló:', e.message);
        hits = [];
      }
    }
    hits = hits.slice(0, 6);
    if (!hits.length) return [];

    // Filtro K-Drama: descarta solo si el país es claramente otro (fail-open)
    const b = await base(mirror);
    if (!b) return [];
    const checked = await pMap(hits, async (h) => {
      try {
        const p = await getPage(`${b}${mirror.detailPath}${h.slug}`, { referer: b + '/', timeoutMs: 10000 });
        const cc = countryOf(p.body);
        if (cc === 'OTHER') return null;
        const { poster } = pickArt(unwrapNextImages(p.body));
        const year = parseYear(p.body);
        return { ...h, name: parseTitle(p.body, h.slug) || h.name, poster, year, mirror, country: countryName(p.body) };
      } catch (_) {
        return h; // fail-open
      }
    }, 6);
    return checked.filter(Boolean).slice(0, 10);
  });
}

// ---------------------------------------------------------------------------
// Streams HLS
// ---------------------------------------------------------------------------

function extractEmbedLinks(html) {
  const out = [];
  const seen = new Set();
  const push = (url, via) => {
    const u = String(url || '').replace(/\\\//g, '/').trim();
    if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
    if (/doramasflix|googletag|facebook|twitter|telegram|whatsapp/i.test(u)) return;
    seen.add(u);
    out.push({ url: u, via });
  };
  const s = String(html || '');
  // iframes
  const reFrame = /<iframe\b[^>]*\bsrc=["']([^"']+)["']/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = reFrame.exec(s)) !== null) push(m[1], 'iframe');
  // __NEXT_DATA__ apollo: "link":"https://..."
  const reLink = /"link"\s*:\s*"(https?:[^"]+)"/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = reLink.exec(s)) !== null) push(m[1], 'next');
  // server.json.link con comillas escapadas
  const reLink2 = /\\"link\\"\s*:\s*\\"(https?:[^\\"]+)\\"/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = reLink2.exec(s)) !== null) push(m[1], 'next');
  return out.slice(0, 12);
}

async function getStreams(slug, season, episode, opts = {}) {
  const mirror = opts.mirror || PRIMARY;
  const b = await base(mirror);
  if (!b) throw new Error(`${mirror.label}: espejo caído`);
  const referer = `${b}${mirror.detailPath}${slug}`;
  const se = `${Number(season)}x${Number(episode)}`;
  // El sitio puede exigir la barra final y, sobre todo, la ruta real del
  // enlace (cada espejo usa /capitulos/ o /episodios/). Se prueban en orden.
  const realUrl = epUrlCache.get(`dfxurl:${mirror.key}:${slug}:${se}`);
  const candidates = [];
  const add = (u) => { if (u && !candidates.includes(u)) candidates.push(u); };
  add(realUrl);
  for (const path of mirror.episodePaths) {
    add(`${b}${path}${slug}-${se}`);
    add(`${b}${path}${slug}-${se}/`);
  }
  let page = null;
  let lastErr = null;
  for (const u of candidates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      page = await getPage(u, { referer, timeoutMs: 15000 });
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!page) throw lastErr || new Error('Episodio no encontrado');
  const html = page.body;

  const links = extractEmbedLinks(html);
  // Atajo: m3u8 directo en la página
  const { collectM3u8 } = require('./resolvers');
  const direct = collectM3u8(html, page.url);
  const audio = langOf(slug);
  const diag = {
    page: candidates[0],
    mirror: mirror.key,
    tried: candidates,
    finalUrl: page.url,
    pageChars: html.length,
    direct: direct.length,
    embeds: links.length,
    hls: 0,
    reason: null,
  };
  const found = [];
  for (const u of [...new Set(direct)].slice(0, 4)) {
    found.push({
      url: u,
      quality: require('./util').qualityFromUrl(u),
      headers: { 'User-Agent': require('./util').DESKTOP_UA, Referer: page.url },
      subtitles: [],
      server: prettyServer(hostOf(u)),
      audio, source: SOURCE, slug, episode: Number(episode),
    });
  }

  const embeds = links.map((l) => ({ url: l.url, server: prettyServer(l.url), referer: page.url }));
  const resolved = await resolveEmbedList(embeds, {
    referer: page.url, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  diag.resolve = resolved && resolved.diag ? resolved.diag : null;
  const label = mirror.label;
  for (const r of resolved) found.push({ ...r, audio, source: label, slug, episode: Number(episode) });

  diag.hls = found.length;
  if (!found.length) {
    diag.reason = links.length || direct.length
      ? 'los embeds no devolvieron .m3u8'
      : 'la página del episodio no trae embeds';
  }

  // Dedupe por URL
  const seen = new Set();
  return tagDiag(found.filter((x) => !seen.has(x.url) && (seen.add(x.url), true)), diag);
}

/**
 * Fuente independiente por espejo: cada una busca, resuelve y etiqueta con su
 * propio nombre, para que en Stremio se vea de qué web sale cada stream.
 */
function createSource(mirror) {
  return {
    key: `dfx-${mirror.key}`,
    label: mirror.label,
    mirror,
    searchShows: (q) => searchShows(q, { mirror }),
    getMeta: (slug) => getMeta(slug, { mirror }),
    getStreams: (slug, season, episode, opts = {}) => getStreams(slug, season, episode, { ...opts, mirror }),
  };
}

module.exports = {
  MIRRORS,
  ACTIVE_MIRRORS,
  BASES,
  SOURCE,
  base,
  anyBase,
  createSource,
  searchShows,
  getMeta,
  getStreams,
  countryOf,
  scanEpisodeLinks,
  scanEpisodeUrls,
  scanSeasonLinks,
  extractEmbedLinks,
  pickArt,
  unwrapNextImages,
};
