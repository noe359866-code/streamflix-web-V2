'use strict';

/**
 * K-Drama HLS · Addon Stremio
 * Series coreanas en español desde DoramasYT, DoramasFlix y AsiaLiveAction.
 * SOLO entrega streams HLS (.m3u8); cualquier mp4 se descarta.
 */

const { addonBuilder } = require('stremio-addon-sdk');
const dyt = require('./lib/doramasyt');
const dfx = require('./lib/doramasflix');
const ala = require('./lib/asialiveaction');
const { toStremioSubs } = require('./lib/resolvers');
const { withTimeout, log } = require('./lib/util');
const { Cache } = require('./lib/cache');

const PKG = require('./package.json');

const ADDON_ID = 'com.streamflix.kdramahls';
const CATALOG_PAGE = 24;

const manifest = {
  id: ADDON_ID,
  version: PKG.version,
  name: 'K-Drama HLS',
  description: 'K-Dramas en español (DoramasYT · DoramasFlix · AsiaLiveAction). Solo streams HLS.',
  logo: 'https://raw.githubusercontent.com/noe359866-code/streamflix-web-V2/main/stremio-kdramahls/logo.png',
  resources: ['catalog', 'meta', 'stream'],
  types: ['series'],
  idPrefixes: ['kd:'],
  catalogs: [
    {
      type: 'series',
      id: 'kd-dyt-kdrama',
      name: 'K-Dramas',
      extra: [{ name: 'skip' }],
    },
    {
      type: 'series',
      id: 'kd-dyt-emision',
      name: 'En emisión',
      extra: [{ name: 'skip' }],
    },
    {
      type: 'series',
      id: 'kd-search',
      name: 'Buscar K-Dramas',
      extra: [{ name: 'search', isRequired: true }],
    },
  ],
  behaviorHints: { configurable: false },
};

const builder = new addonBuilder(manifest);

// ---------------------------------------------------------------------------
// IDs:
//   meta  kd:dyt:<slug> | kd:dfx:<slug> | kd:ala:<tmdbId>:<season>:<slug>
//   video <metaId>:<season>:<ep> (dyt/dfx) | <metaId>:<ep> (ala, temporada fija)
// ---------------------------------------------------------------------------

function parseVideoId(id) {
  const parts = String(id || '').split(':');
  if (parts[0] !== 'kd' || parts.length < 4) return null;
  const src = parts[1];
  if (src === 'ala') {
    if (parts.length < 6) return null;
    const ep = Number(parts[parts.length - 1]);
    const slug = parts.slice(4, parts.length - 1).join(':');
    const tmdbId = parts[2];
    const season = Number(parts[3]);
    if (!tmdbId || !Number.isFinite(season) || !Number.isFinite(ep)) return null;
    return { src, tmdbId, season, slug, episode: ep, metaId: `kd:ala:${tmdbId}:${season}:${slug}` };
  }
  if (src === 'dyt' || src === 'dfx') {
    const ep = Number(parts[parts.length - 1]);
    const season = Number(parts[parts.length - 2]);
    const slug = parts.slice(2, parts.length - 2).join(':');
    if (!slug || !Number.isFinite(season) || !Number.isFinite(ep)) return null;
    return { src, slug, season, episode: ep, metaId: `kd:${src}:${slug}` };
  }
  return null;
}

function parseMetaId(id) {
  const parts = String(id || '').split(':');
  if (parts[0] !== 'kd' || parts.length < 3) return null;
  const src = parts[1];
  if (src === 'ala') {
    if (parts.length < 5) return null;
    return { src, tmdbId: parts[2], season: Number(parts[3]), slug: parts.slice(4).join(':') };
  }
  if (src === 'dyt' || src === 'dfx') {
    return { src, slug: parts.slice(2).join(':') };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Mapeo a objetos Stremio
// ---------------------------------------------------------------------------

function toCatalogMeta(item, src) {
  const m = {
    id: item.id,
    type: 'series',
    name: item.name,
    poster: item.poster,
    posterShape: 'poster',
  };
  if (item.background) m.background = item.background;
  if (item.description) m.description = item.description;
  if (item.genres) m.genres = item.genres;
  if (item.year) m.releaseInfo = String(item.year);
  return m;
}

function toStream(r) {
  const title = `${r.server || 'HLS'} · ${r.quality || 'Auto'}\n${r.audio || 'Sub Español'} · ${r.source || ''}`;
  const reqHeaders = { ...(r.headers || {}) };
  if (!reqHeaders['User-Agent']) reqHeaders['User-Agent'] = 'Mozilla/5.0';
  const s = {
    url: r.url,
    name: 'KDrama HLS',
    title,
    description: title,
    behaviorHints: {
      notWebReady: true, // obligatorio con proxyHeaders (HLS con Referer)
      bingeGroup: `kdramahls-${(r.quality || 'auto').toLowerCase()}`,
      filename: `kdramahls-${r.slug || 'ep'}-e${r.episode ?? ''}.m3u8`,
      proxyHeaders: { request: reqHeaders },
    },
  };
  if (r.subtitles && r.subtitles.length) {
    s.subtitles = toStremioSubs(r.subtitles, r.server);
  }
  return s;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const catalogCache = new Cache(5 * 60 * 1000, 100);

builder.defineCatalogHandler(async (args) => {
  const { type, id, extra = {} } = args;
  if (type !== 'series') return { metas: [] };
  const skip = Math.max(0, Number(extra.skip || 0));
  const page = Math.floor(skip / CATALOG_PAGE) + 1;

  try {
    if (id === 'kd-dyt-kdrama') {
      const cards = await withTimeout(catalogCache.getOrSet(`kdrama:${page}`, () => dyt.catalogKDrama(page)), 20000, 'cat kdrama');
      const metas = cards.map((c) => toCatalogMeta({
        id: `kd:dyt:${c.slug}`, name: c.title, poster: c.poster,
        description: `Fuente: DoramasYT · ${c.title}`,
      }));
      return { metas, cacheMaxAge: 3600 };
    }

    if (id === 'kd-dyt-emision') {
      const cards = await withTimeout(catalogCache.getOrSet(`emision:${page}`, () => dyt.catalogEmision(page)), 20000, 'cat emision');
      const metas = cards.map((c) => toCatalogMeta({
        id: `kd:dyt:${c.slug}`, name: c.title, poster: c.poster,
        description: `Fuente: DoramasYT · En emisión`,
      }));
      return { metas, cacheMaxAge: 1800 };
    }

    if (id === 'kd-search') {
      const q = String(extra.search || '').trim();
      if (q.length < 2) return { metas: [] };
      const [rDyt, rDfx, rAla] = await Promise.allSettled([
        withTimeout(dyt.searchShows(q), 18000, 'search dyt'),
        withTimeout(dfx.searchShows(q), 25000, 'search dfx'),
        withTimeout(ala.searchShows(q), 18000, 'search ala'),
      ]);
      const metas = [];
      if (rDyt.status === 'fulfilled') {
        for (const c of (rDyt.value || []).slice(0, 10)) {
          metas.push(toCatalogMeta({
            id: `kd:dyt:${c.slug}`, name: c.title, poster: c.poster,
            description: `Fuente: DoramasYT`,
          }));
        }
      }
      if (rDfx.status === 'fulfilled') {
        for (const h of (rDfx.value || []).slice(0, 10)) {
          metas.push(toCatalogMeta({
            id: `kd:dfx:${h.slug}`, name: h.name, poster: h.poster, year: h.year,
            description: `Fuente: DoramasFlix${h.country ? ` · ${h.country}` : ''}`,
          }));
        }
      }
      if (rAla.status === 'fulfilled') {
        for (const t of (rAla.value || []).slice(0, 10)) {
          metas.push(toCatalogMeta({
            id: `kd:ala:${t.tmdbId}:${t.season}:${t.slug}`, name: t.title, poster: t.poster,
            description: `Fuente: AsiaLiveAction · Temporada ${t.season}`,
          }));
        }
      }
      log('catalog', `búsqueda "${q}": ${metas.length} resultados`);
      return { metas };
    }

    return { metas: [] };
  } catch (e) {
    log('catalog', id, 'error:', e.message);
    return { metas: [] };
  }
});

builder.defineMetaHandler(async (args) => {
  const { type, id } = args;
  if (type !== 'series') return { meta: null };
  const p = parseMetaId(id);
  if (!p) return { meta: null };
  try {
    if (p.src === 'dyt') {
      const meta = await withTimeout(dyt.getMeta(p.slug), 45000, 'meta dyt');
      return { meta, cacheMaxAge: 86400 };
    }
    if (p.src === 'dfx') {
      const meta = await withTimeout(dfx.getMeta(p.slug), 45000, 'meta dfx');
      return { meta, cacheMaxAge: 86400 };
    }
    if (p.src === 'ala') {
      const meta = await withTimeout(ala.getMeta(p.tmdbId, p.season, p.slug), 45000, 'meta ala');
      return { meta, cacheMaxAge: 86400 };
    }
  } catch (e) {
    log('meta', id, 'error:', e.message);
  }
  return { meta: null };
});

builder.defineStreamHandler(async (args) => {
  const { type, id } = args;
  if (type !== 'series') return { streams: [] };
  const p = parseVideoId(id);
  if (!p) return { streams: [] };
  try {
    let list = [];
    if (p.src === 'dyt') {
      list = await withTimeout(dyt.getStreams(p.slug, p.episode), 40000, 'stream dyt');
    } else if (p.src === 'dfx') {
      list = await withTimeout(dfx.getStreams(p.slug, p.season, p.episode), 40000, 'stream dfx');
    } else if (p.src === 'ala') {
      list = await withTimeout(ala.getStreams(p.tmdbId, p.season, p.slug, p.episode), 45000, 'stream ala');
    }
    // HLS-only: doble verificación + límite
    const streams = (list || [])
      .filter((r) => r && r.url && /\.m3u8(?:[?#]|$)/i.test(r.url))
      .slice(0, 8)
      .map(toStream);
    log('stream', id, `-> ${streams.length} HLS`);
    return { streams };
  } catch (e) {
    log('stream', id, 'error:', e.message);
    return { streams: [] };
  }
});

module.exports = { builder, manifest, parseVideoId, parseMetaId, toStream };
