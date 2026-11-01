'use strict';

/**
 * K-Drama HLS · Addon Stremio
 *
 * SOLO STREAMS. Sin catálogos y sin fichas (meta): el addon no "busca" nada
 * en la interfaz. Stremio lo llama cuando abres cualquier película/serie y le
 * pasa el ID de IMDb (`tt1234567` o `tt1234567:1:3`); entonces:
 *
 *   IMDb -> título (ES/EN) -> búsqueda en DoramasYT / DoramasFlix / Doramasia /
 *   TuDorama / DeTodoPelículas / DoramasPrincess / DoramasLat / Latanime /
 *   AnimeJara / InfinityAnime / AnimeYT / LACartoons / Danimados /
 *   VerPelículasUltra / Cuevana 3 / PelisJuanita / LaMovie -> episodio
 *   equivalente -> HLS (.m3u8)
 *
 * Excepciones documentadas: FacilitoPlay ofrece un iframe (`externalUrl`) y
 * FreePelis publica MP4 directos (`kind: 'video'`, reproducibles en Stremio)
 * más una ficha de respaldo (`externalUrl`). Los MP4/MKV de cualquier otra
 * fuente se descartan.
 */

const { addonBuilder } = require('stremio-addon-sdk');
const { toStremioSubs } = require('./lib/resolvers');
const { resolveStreams } = require('./lib/pipeline');
const { parseImdbId } = require('./lib/imdb');
const { slugify, log } = require('./lib/util');

const PKG = require('./package.json');

const ADDON_ID = 'com.streamflix.kdramahls';
const ADDON_NAME = 'K-Drama HLS';

const manifest = {
  id: ADDON_ID,
  version: PKG.version,
  name: ADDON_NAME,
  description:
    'Solo streams HLS. Abre cualquier película o serie en Stremio y busca su título ' +
    'en DoramasYT, DoramasFlix (.co/.in), Doramasia, TuDorama, DoramasFlix.beer, ' +
    'DoramasPrincess y DoramasLat (doramas), en DeTodoPelículas (películas y series ' +
    'en español latino), en Latanime, AnimeJara, InfinityAnime y AnimeYT (anime), ' +
    'en LACartoons y Danimados (animación clásica) y en VerPelículasUltra, Cuevana 3, ' +
    'PelisJuanita y LaMovie (cine en español), y en Embed69 (embeds en español ' +
    'por ID de IMDb), CineHax (por ID de TMDB), FacilitoPlay ' +
    '(reproductor embebido por ID de TMDB) y FreePelis (MP4 directos y enlace ' +
    'a su ficha pública por título). ' +
    'Sin catálogo: enlaces .m3u8, MP4 de FreePelis, un embed y enlaces externos.',
  logo: 'https://raw.githubusercontent.com/noe359866-code/streamflix-web-V2/main/stremio-kdramahls/logo.png',
  resources: ['stream'],
  types: ['movie', 'series'], // películas: DeTodoPelículas, AnimeJara, AnimeYT y las pv-*; series: el resto
  idPrefixes: ['tt'],
  catalogs: [], // addon de solo streams: no aporta catálogo
  behaviorHints: { configurable: false },
};

const builder = new addonBuilder(manifest);

// ---------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------

/**
 * Convierte un resultado del pipeline en un stream de Stremio.
 * Los HLS llevan proxyHeaders para el Referer del servidor de origen. Los MP4
 * de FreePelis (`kind: 'video'`) se entregan como URL directa sin proxy, para
 * que el reproductor nativo de Stremio los abra; FacilitoPlay (`iframe`) y el
 * respaldo de FreePelis (`external`) van como externalUrl.
 */
function toStream(r) {
  const quality = r.quality || 'Auto';
  const audio = r.audio || 'Sub Español';
  const source = r.source || 'Dorama';
  const server = r.server || 'HLS';
  const season = Number(r.matchedSeason);
  const episode = r.matchedEpisode != null ? Number(r.matchedEpisode) : null;
  let epTag = '';
  if (episode != null) {
    epTag = Number.isFinite(season) && season > 1 ? `T${season}E${episode}` : `E${episode}`;
  }

  const isVideo = r.kind === 'video';
  const title = `${server} · ${quality}${isVideo ? ' · MP4' : ''}\n${[audio, source, epTag].filter(Boolean).join(' · ')}`;
  const description = r.matchTitle
    ? `${r.matchTitle}${epTag ? ` · ${epTag}` : ''} — ${server} · ${quality} · ${audio} · ${source}`
    : title;

  const reqHeaders = { ...(r.headers || {}) };
  if (!reqHeaders['User-Agent']) reqHeaders['User-Agent'] = 'Mozilla/5.0';

  // FacilitoPlay solo ofrece un iframe y FreePelis añade la ficha como
  // respaldo: Stremio abre su `externalUrl` en el navegador. (Los MP4 de
  // FreePelis NO pasan por aquí: van como `url` directa más abajo.) No se
  // aplica el proxy de cabeceras porque no hay .m3u8 que descargar.
  // `external: true` es una pista para la web (Stremio ignora campos
  // desconocidos): abre una pestaña en vez de iframe.
  if ((r.kind === 'iframe' || r.kind === 'external') && r.externalUrl) {
    const isExternal = r.kind === 'external';
    return {
      externalUrl: r.externalUrl,
      ...(isExternal ? { external: true } : {}),
      name: ADDON_NAME,
      title: isExternal
        ? `FreePelis · Abrir en el navegador\n${[audio, 'puede pedir cuenta', epTag].filter(Boolean).join(' · ')}`
        : `FacilitoPlay · Reproductor embebido\n${[audio, 'abre en el navegador', epTag].filter(Boolean).join(' · ')}`,
      description: isExternal
        ? `${r.matchTitle || title} — Ficha pública de FreePelis. No es un .m3u8: se abre en el navegador y el sitio puede pedir una cuenta gratuita.`
        : `${r.matchTitle || title} — Reproductor FacilitoPlay (iframe). Requiere abrirse desde una página; no es un enlace .m3u8.`,
      behaviorHints: {
        notWebReady: true,
        bingeGroup: `kdramahls-${slugify(source)}-${isExternal ? 'external' : 'embed'}`,
      },
    };
  }

  // Un MP4 se reproduce directamente: sin proxy y con notWebReady:false.
  // Los HLS sí necesitan proxyHeaders para el Referer del servidor de origen.
  const hints = isVideo
    ? {
      notWebReady: false,
      bingeGroup: `kdramahls-${slugify(source)}-${slugify(server)}-mp4`,
    }
    : {
      notWebReady: true, // necesario para que el proxy aplique proxyHeaders
      bingeGroup: `kdramahls-${slugify(source)}-${slugify(server)}`,
      proxyHeaders: { request: reqHeaders },
    };
  if (r.url) {
    hints.filename = `kdramahls-${slugify(r.matchTitle || 'dorama')}${epTag ? `-${epTag.toLowerCase()}` : ''}.${isVideo ? 'mp4' : 'm3u8'}`;
  }

  const stream = {
    url: r.url,
    name: ADDON_NAME,
    title,
    description: isVideo
      ? `${description} — MP4 directo publicado por FreePelis; su web puede pedir una cuenta al reproducir.`
      : description,
    behaviorHints: hints,
  };
  if (Array.isArray(r.subtitles) && r.subtitles.length) {
    stream.subtitles = toStremioSubs(r.subtitles, r.server);
  }
  return stream;
}

builder.defineStreamHandler(async (args) => {
  const { type, id } = args || {};
  if (type !== 'series' && type !== 'movie') return { streams: [] };
  if (!parseImdbId(id)) {
    log('stream', 'ID ignorado:', id);
    return { streams: [] };
  }

  const budgetMs = Number(process.env.STREAM_BUDGET_MS) || 40000;
  try {
    const result = await resolveStreams({ id, type, budgetMs });
    const streams = (result.streams || []).map(toStream).slice(0, 12);
    if (!streams.length) {
      log('stream', id, 'sin streams:', result.reason || 'sin HLS en las webs');
    }
    return {
      streams,
      cacheMaxAge: streams.length ? 300 : 60, // 5 min si hubo streams, 1 min si no
      staleRevalidate: 3600,
      staleError: 86400,
    };
  } catch (e) {
    log('stream', id, 'error:', e.message);
    return { streams: [] };
  }
});

module.exports = { builder, manifest, toStream, parseImdbId, ADDON_ID };
