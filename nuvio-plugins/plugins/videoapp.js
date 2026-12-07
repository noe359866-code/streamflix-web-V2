/**
 * videoapp.js — plugin de Nuvio para el catálogo VideoAPI (videoapp.mov).
 *
 * Reemplaza a Youplex, cuyo scraper murió (`Scraper JSON HTTP 403` con
 * `attemptedProviders: []`): la web seguía en pie pero nunca devolvía vídeo.
 *
 * Este host es distinto: su catálogo está indexado directamente por el id de
 * TMDB, así que NO hace falta buscador ni sitio intermediario.
 *
 *   película: https://videoapp.mov/e/movie/<tmdbId>
 *   serie:    https://videoapp.mov/e/tv/<tmdbId>/<temporada>/<episodio>
 *
 * Comprobado con 550, 912649, 1396 (S1E1), 1399 (S1E1): siempre devuelve el
 * título y la duración correctos ("El Club de la Pelea" 2:19:06, "Principio
 * del fin" 58:20, "Se acerca el invierno" 1:01:37). El player sirve un
 * intersticial con el formulario #playback (o un grant) y, tras el POST, el
 * .m3u8 del CDN; lib/resolvers.js ya implementa ese flujo completo
 * (resolveVideoApp: grant/credential + cabecera X-XVS-Playback).
 *
 * Ventaja frente a scrapear un sitio: no hay búsqueda por título, así que no
 * hay falsos positivos por homónimos ni depende de que el sitio publique el
 * enlace. La única condición es que el título exista en TMDB, que es de donde
 * Nuvio saca el id de todos modos.
 */
var core = require("../lib/core.js");
var resolvers = require("../lib/resolvers.js");
var subs = require("../lib/subs.js");

var BASE = "https://videoapp.mov";
var PLAYER_HOSTS = ["https://videoapp.mov", "https://videoapp.zip"];

function playerUrlFor(host, tmdbId, isMovie, season, episode) {
  if (isMovie) return host + "/e/movie/" + encodeURIComponent(String(tmdbId));
  return (
    host +
    "/e/tv/" +
    encodeURIComponent(String(tmdbId)) +
    "/" +
    encodeURIComponent(String(season || 1)) +
    "/" +
    encodeURIComponent(String(episode || 1))
  );
}

/**
 * Un player caído no debe tumbar la petición: se prueban los hosts en orden y
 * gana el primero que resuelva. Devuelve [] si ninguno lo hace.
 */
function resolveFromHosts(urls) {
  var index = 0;
  function step() {
    if (index >= urls.length) return Promise.resolve(null);
    var url = urls[index++];
    return resolvers.resolveOne(url).then(function (one) {
      if (one && one.url) {
        core.log("[VideoAPI] resuelto", url, "->", one.url);
        return one;
      }
      return step();
    });
  }
  return step();
}

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  core.log("[VideoAPI] petición", mediaType, tmdbId, season, episode);

  var id = core.tmdbIdOf(tmdbId, { tmdbId: tmdbId });
  if (!id) {
    core.log("[VideoAPI] sin id de TMDB");
    return Promise.resolve([]);
  }

  var urls = [];
  for (var i = 0; i < PLAYER_HOSTS.length; i++) {
    urls.push(playerUrlFor(PLAYER_HOSTS[i], id, isMovie, season, episode));
  }

  return resolveFromHosts(urls)
    .then(function (one) {
      if (!one) {
        core.log("[VideoAPI] sin streams");
        return [];
      }
      // El .m3u8 del CDN sólo necesita User-Agent; el Referer del player
      // pertenece a la cadena de resolución, no al stream final.
      var headers = core.merge({ "User-Agent": core.UA }, one.headers || {});
      delete headers.Referer;
      delete headers.referer;

      var quality = one.quality || core.qualityFromUrl(one.url);
      var stream = core.makeStream(
        "VideoAPI · Latino",
        quality + " · Latino" + (isMovie ? "" : " · T" + (season || 1) + "E" + (episode || 1)),
        one.url,
        quality,
        headers,
        "videoapp"
      );

      var list = core.dedupe([stream]);
      return subs.attach(
        list,
        isMovie ? "movie" : "series",
        "tmdb:" + id,
        {
          tmdbId: id,
          season: isMovie ? null : season || 1,
          episode: isMovie ? null : episode || 1,
        },
        6000
      );
    })
    .catch(function (err) {
      core.log("[VideoAPI] error", err && err.message);
      return [];
    });
}

/**
 * Prueba de humo en vivo. `live.js` la llama con (objeto tmdb, isMovie), así
 * que se aceptan las dos formas y SIEMPRE se devuelve texto: el diagnóstico va
 * dentro del mensaje del run y un objeto saldría como "[object Object]".
 */
function searchProbe(tmdb, isMovie) {
  var id = core.tmdbIdOf("", tmdb) || (tmdb && tmdb.id) || "550";
  var url = playerUrlFor(BASE, id, isMovie !== false);
  return core
    .request(url, { headers: { "User-Agent": core.UA }, timeout: 15000, retries: 0 })
    .then(function (res) {
      if (!res) return "sin respuesta";
      if (!res.ok) return "HTTP " + res.status + " (bloqueado o caído)";
      var html = res.text || "";
      var signals = [];
      if (/id=["']playback["']/i.test(html)) signals.push("intersticial-playback");
      if (/<iframe[^>]+src=/i.test(html)) signals.push("iframe");
      if (/\.m3u8/i.test(html)) signals.push("m3u8-directo");
      var title = core.titleFromHtml(html);
      return (
        "HTTP 200, " +
        html.length +
        " bytes" +
        (title ? ", título '" + title + "'" : "") +
        " [" +
        (signals.join(",") || "sin señales") +
        "]"
      );
    })
    .catch(function (e) {
      return "error: " + e.message;
    });
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    playerUrlFor: playerUrlFor,
    resolveFromHosts: resolveFromHosts,
    searchProbe: searchProbe,
  },
};
