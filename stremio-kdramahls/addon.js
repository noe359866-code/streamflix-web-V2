'use strict';

/**
 * Hydra · Addon Stremio (solo streams)
 *
 * Stremio llama al addon cuando abres cualquier película o serie y le pasa el
 * ID de IMDb (`tt1234567` o `tt1234567:1:3`). Hydra resuelve el título,
 * consulta TODAS sus fuentes en paralelo y devuelve una lista neutral de
 * enlaces reproducibles: HLS (.m3u8) a través del relay firmado, archivos
 * directos (MP4/MKV/WebM) y, como último recurso, el enlace a la ficha original.
 * Los embeds no se envían.
 *
 * Regla de marca: los nombres de las fuentes son internos (pipeline, logs y
 * /debug con `reveal=1`). Nunca aparecen en el manifiesto, en la landing, en
 * el nombre del addon ni en los títulos/descripciones de los streams que ve
 * el usuario. Muchas cabezas, una sola lista.
 */

const { addonBuilder } = require('stremio-addon-sdk');
const { toStremioSubs } = require('./lib/resolvers');
const { resolveStreams, MAX_STREAMS } = require('./lib/pipeline');
const { parseImdbId } = require('./lib/imdb');
const { normalizeId } = require('./lib/stremioIds');
const { isSafeUrl } = require('./lib/safeUrl');
const { currentBase } = require('./lib/publicBase');
const mediaRelay = require('./lib/mediaRelay');
const { slugify, log, mediaExt } = require('./lib/util');

const PKG = require('./package.json');

const ADDON_ID = 'com.streamflix.hydra';
const ADDON_NAME = 'Hydra';
// Stremio descarta la lista de un addon que tarda demasiado (y entonces parece
// que "no hay enlaces", aunque el navegador sí los vea porque /debug espera
// 45 s). Por eso el presupuesto de la PRIMERA respuesta es corto: se contesta
// con lo que haya y el resto se resuelve en segundo plano para dejarlo en
// caché; a la siguiente apertura del mismo título la lista ya llega completa.
const DEFAULT_BUDGET_MS = Number(process.env.STREAM_BUDGET_MS) || 7000;
// Presupuesto de la resolución de fondo (la que rellena la caché).
const FULL_BUDGET_MS = Number(process.env.STREAM_FULL_BUDGET_MS) || 45000;
// En los tests no se lanza trabajo de fondo (no hay red y alargaría el proceso).
const PREWARM = !/^(0|false|no|off)$/i.test(String(process.env.HYDRA_PREWARM ?? '1'))
  && !process.env.NODE_TEST_CONTEXT;

const manifest = {
  id: ADDON_ID,
  version: PKG.version,
  name: ADDON_NAME,
  description:
    'Hydra reúne en un solo addon todo lo que Stremio puede reproducir de ' +
    'cualquier película o serie: HLS (.m3u8) y archivos directos (MP4/MKV/WebM), ' +
    'más el enlace a la ficha original cuando no hay otra cosa. Sin catálogo, sin ajustes y sin ' +
    'nombres de proveedores: muchas cabezas, una sola lista de streams. ' +
    'Compatible con catálogos de IMDb, anime (Kitsu/MAL/AniList) y TMDB. ' +
    'Abre un título y elige un enlace.',
  // Ruta relativa: server.js la convierte en URL pública en /manifest.json.
  // (El repo es privado, así que raw.githubusercontent.com devuelve 404.)
  logo: '/logo.png',
  resources: ['stream'],
  // `anime` lo usan los catálogos de Kitsu/MAL; sin él Stremio no llama al
  // addon para esos títulos. Los prefijos externos se traducen a IMDb en
  // lib/stremioIds.js antes de entrar al pipeline.
  types: ['movie', 'series', 'anime'],
  idPrefixes: ['tt', 'kitsu', 'mal', 'anilist', 'anidb', 'tmdb', 'tvdb'],
  catalogs: [], // addon de solo streams: no aporta catálogo
  behaviorHints: { configurable: false },
};

const builder = new addonBuilder(manifest);

// ---------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------

/**
 * Convierte un resultado del pipeline en un stream de Stremio con marca neutra.
 * Los HLS se entregan por el relay firmado de Hydra (con `HYDRA_RELAY=0` vuelven
 * a `proxyHeaders` para el Referer del origen); los archivos directos
 * (`kind: 'video'`: MP4/MKV/WebM…) van como URL y sin proxy, para que los abra
 * el reproductor nativo, salvo `HYDRA_RELAY_VIDEO=1`; `iframe` y `external` van
 * como externalUrl.
 *
 * `index` solo numera los enlaces: permite distinguir opciones sin revelar de
 * dónde viene cada una.
 */
function toStream(r, index = 0) {
  const quality = r.quality || 'Auto';
  const audio = r.audio || 'Sub Español';
  const season = Number(r.matchedSeason);
  const episode = r.matchedEpisode != null ? Number(r.matchedEpisode) : null;
  let epTag = '';
  if (episode != null) {
    epTag = Number.isFinite(season) && season > 1 ? `T${season}E${episode}` : `E${episode}`;
  }

  // Un enlace directo se reconoce por la extensión aunque la fuente no marque
  // `kind`: así un .mp4/.mkv nunca se anuncia como HLS ni acaba con proxy.
  const ext = mediaExt(r.url);
  const isVideo = r.kind === 'video' || r.format === 'video' || !!ext;
  const isExternal = r.kind === 'external';
  const isEmbed = r.kind === 'iframe';
  const fileKind = ext ? ext.toUpperCase() : 'MP4';
  const label = isEmbed ? 'Reproductor embebido'
    : isExternal ? 'Abrir en el navegador'
      : `Hydra · ${quality} · ${isVideo ? fileKind : 'HLS'}`;
  const line2 = [audio, epTag, `Enlace ${index + 1}`].filter(Boolean).join(' · ');
  const title = isEmbed || isExternal
    ? `${ADDON_NAME} · ${label}\n${[audio, epTag, `Enlace ${index + 1}`].filter(Boolean).join(' · ')}`
    : `${label}\n${line2}`;
  const description = r.matchTitle
    ? `${r.matchTitle}${epTag ? ` · ${epTag}` : ''} — ${ADDON_NAME} · ${quality} · ${audio}`
    : title;

  const reqHeaders = { ...(r.headers || {}) };
  if (!reqHeaders['User-Agent']) reqHeaders['User-Agent'] = 'Mozilla/5.0';

  // Un iframe/embebido o una ficha externa se abre en el navegador. No hay
  // .m3u8 que descargar, así que no se aplica el proxy de cabeceras.
  // `external: true` es una pista para la web (Stremio ignora campos
  // desconocidos): abre una pestaña en vez de iframe.
  if ((isEmbed || isExternal) && r.externalUrl) {
    return {
      externalUrl: r.externalUrl,
      ...(isExternal ? { external: true } : {}),
      name: ADDON_NAME,
      title,
      description: isExternal
        ? `${r.matchTitle || label} — Enlace al reproductor original. No es un .m3u8: se abre en el navegador y el sitio puede pedir una cuenta gratuita.`
        : `${r.matchTitle || label} — Reproductor embebido. Requiere abrirse desde una página; no es un enlace .m3u8.`,
      behaviorHints: {
        notWebReady: true,
        bingeGroup: `hydra-${isExternal ? 'external' : 'embed'}`,
      },
    };
  }

  // v3.11.0: los HLS se entregan a través del relay firmado de Hydra. Así el
  // manifiesto y los segmentos salen por el proxy saliente con el Referer/Origin
  // que pide el CDN, sin depender de `proxyHeaders` de Stremio. Los archivos
  // directos con cabeceras también usan relay; los demás siguen nativos.
  const target = String(r.url || '');
  const alreadyRelay = mediaRelay.isRelayUrl(target);
  const relayable = mediaRelay.relayEnabled() && !!target && isSafeUrl(target) && !alreadyRelay;
  const relayHls = relayable && !isVideo;
  // Los MP4 extraídos también pueden exigir Referer/Origin. Mandarlos
  // directamente perdía esas cabeceras en clientes sin proxy propio.
  const protectedVideo = isVideo && Object.entries(r.headers || {}).some(([key, value]) =>
    /^(referer|origin|cookie)$/i.test(key) && value);
  const relayVideo = relayable && isVideo && (mediaRelay.videoRelayEnabled() || protectedVideo);
  const usingRelay = alreadyRelay || relayHls || relayVideo;
  const outUrl = (relayHls || relayVideo)
    ? mediaRelay.relayUrl(target, reqHeaders, currentBase())
    : target;

  // Con relay la URL ya es "web ready": Stremio la abre directamente y el
  // addon aplica las cabeceras. Sin relay, HLS mantiene proxyHeaders.
  const hints = isVideo
    ? { notWebReady: !usingRelay && !!protectedVideo, bingeGroup: `hydra-${ext || 'mp4'}`,
      ...(!usingRelay && protectedVideo ? { proxyHeaders: { request: reqHeaders } } : {}) }
    : usingRelay
      ? { notWebReady: false, bingeGroup: 'hydra-hls' }
      : {
        notWebReady: true, // necesario para que el proxy aplique proxyHeaders
        bingeGroup: 'hydra-hls',
        proxyHeaders: { request: reqHeaders },
      };
  if (target) {
    hints.filename = `hydra-${slugify(r.matchTitle || 'video')}${epTag ? `-${epTag.toLowerCase()}` : ''}.${isVideo ? (ext || 'mp4') : 'm3u8'}`;
  }

  const stream = {
    url: outUrl,
    name: ADDON_NAME,
    title,
    description: isVideo
      ? `${description} — ${fileKind}${usingRelay ? ` servido por el relay de ${ADDON_NAME}` : protectedVideo ? ' con cabeceras de reproducción' : ' directo, sin proxy'}.`
      : usingRelay ? `${description} — HLS servido por el relay de ${ADDON_NAME}.` : description,
    behaviorHints: hints,
  };
  if (Array.isArray(r.subtitles) && r.subtitles.length) {
    stream.subtitles = toStremioSubs(r.subtitles, ADDON_NAME);
  }
  return stream;
}

/**
 * Resolución de fondo: sin límite de tiempo para Stremio, deja la lista
 * completa en `resultCache` para la siguiente apertura. Nunca lanza.
 */
const warming = new Map();
function prewarm(id, type) {
  if (!PREWARM) return;
  const key = `${type}:${id}`;
  if (warming.has(key)) return;
  try {
    const p = resolveStreams({ id, type, budgetMs: FULL_BUDGET_MS, fresh: true });
    const job = Promise.resolve(p).then((full) => {
      if (full && (full.streams || []).length) {
        log('stream', id, `caché completada: ${full.streams.length} streams`);
      }
    }).catch((e) => log('stream', id, 'prewarm:', e.message))
      .finally(() => warming.delete(key));
    warming.set(key, job);
  } catch (e) {
    log('stream', id, 'prewarm:', e.message);
  }
}

builder.defineStreamHandler(async (args) => {
  const { type, id } = args || {};
  // Stremio puede pedir `type: 'anime'` desde catálogos de Kitsu/MAL.
  if (!['series', 'movie', 'anime'].includes(type)) return { streams: [] };

  const budgetMs = DEFAULT_BUDGET_MS;
  try {
    // Traduce kitsu:/mal:/tmdb:/… a un tt… real. Si el ID ya es de IMDb,
    // normalizeId lo devuelve tal cual sin hacer red.
    const target = await normalizeId(id, type);
    if (!target || !parseImdbId(target.id)) {
      log('stream', 'ID no resuelto:', id);
      return { streams: [] };
    }
    if (target.id !== id) log('stream', `${id} -> ${target.id} (${target.type})`);
    const result = await resolveStreams({ id: target.id, type: target.type, budgetMs });
    const streams = (result.streams || []).map((r, i) => toStream(r, i)).slice(0, MAX_STREAMS);
    if (!streams.length) {
      log('stream', id, 'sin streams:', result.reason || 'sin enlaces en las fuentes');
    }
    if (!streams.length || result.truncated) {
      // Quedaban fuentes por responder: se completan fuera de la petición.
      prewarm(target.id, target.type);
    }
    // NO cachear respuestas vacías: si durante un despliegue el contenedor
    // no respondió, Stremio repetía la lista vacía durante horas.
    return {
      streams,
      cacheMaxAge: streams.length ? 300 : 0,
      staleRevalidate: streams.length ? 3600 : 0,
      staleError: streams.length ? 86400 : 0,
    };
  } catch (e) {
    log('stream', id, 'error:', e.message);
    return { streams: [] };
  }
});

module.exports = {
  builder, manifest, toStream, mediaExt, parseImdbId, ADDON_ID,
  DEFAULT_BUDGET_MS, FULL_BUDGET_MS, prewarm,
};
