/**
 * cinecalidad.js — plugin de Nuvio para https://www.cinecalidad.org
 *
 * Misma familia WordPress + `wp-api/v1` (lib/wpfamily.js). Además del HLS
 * normal, este sitio es el que más «Dual 1080p» publica, así que casi siempre
 * ofrece audio latino además del subtitulado.
 *
 * Comprobado contra el sitio (2026-12): "monkey man" -> _id 47951 ->
 * /player: vimeos.net/embed-… + videoapp.zip/e/movie/560016;
 * "breaking bad" -> serie _id 1552, T1E1 -> 1555.
 *
 * Ojo con el dominio: cinecalidad.rs y cinecalidad.my son espejos con la web
 * distinta (allí los enlaces están en iframes, no en la API); la API vive en
 * cinecalidad.org.
 */
var core = require("../lib/core.js");
var family = require("../lib/wpfamily.js");
var subs = require("../lib/subs.js");

var BASE = "https://cinecalidad.org";

var CFG = {
  base: BASE,
  api: BASE + "/wp-api/v1",
  name: "Cinecalidad",
  label: "Cinecalidad",
  providerId: "cinecalidad",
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
