/**
 * gnula.js — plugin de Nuvio para https://gnula.la
 *
 * Misma familia WordPress + `wp-api/v1` (lib/wpfamily.js):
 *   /wp-api/v1/search?q=&postType=movies|tvshows|animes
 *   /wp-api/v1/player?postId=&demo=0   -> vimeos.net + videoapp.zip
 *
 * Comprobado contra el sitio (2026-12): "alta fidelidad" -> _id 138354,
 * "breaking bad" -> serie _id 42836, T1E1 -> 42841 (el sitio duplica los
 * episodios: wpfamily.episodeIds prueba todas las copias hasta dar con una
 * que tenga servidores).
 *
 * Ojo: gnula.nu NO es este sitio (sirve un anti-bot de un CDN); el dominio del
 * catálogo es gnula.la.
 */
var core = require("../lib/core.js");
var family = require("../lib/wpfamily.js");
var subs = require("../lib/subs.js");

var BASE = "https://gnula.la";

var CFG = {
  base: BASE,
  api: BASE + "/wp-api/v1",
  name: "Gnula",
  label: "Gnula",
  providerId: "gnula",
  headers: {
    "User-Agent": core.UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
    Referer: BASE + "/",
  },
};

function getStreams(tmdbId, mediaType, season, episode) {
  return family.getStreams(CFG, tmdbId, mediaType, season, episode);
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    CFG: CFG,
    searchProbe: function (tmdb) {
      return family.searchProbe(CFG, tmdb);
    },
  },
};
