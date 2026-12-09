/**
 * hackstore.js — plugin de Nuvio para https://hackstore.mx
 *
 * WordPress + `wp-api/v1`, la misma familia que Cuevana 3 y LaMovie, así que
 * toda la cadena vive en lib/wpfamily.js:
 *   /wp-api/v1/search?q=&postType=movies|tvshows|animes -> { posts:[…] }
 *   /wp-api/v1/single/<tipo>?slug=                      -> ficha con _id
 *   /wp-api/v1/single/episodes/list?_id=&season=         -> episodios con _id
 *   /wp-api/v1/player?postId=&demo=0                     -> { embeds:[…] }
 *
 * Comprobado contra el sitio (2026-12):
 *   "alta fidelidad"    -> _id 151321  -> vimeos.net/embed-… + videoapp.zip
 *   "el club de la pelea" -> _id 26206 -> /player: vimeos + videoapp.zip/e/movie/550
 *   "breaking bad"      -> serie _id 24993; T1E1 -> 65368 -> vimeos + videoapp.zip/e/tv/1396/1/1
 *   "one piece"         -> animes _id 124111 (catálogo de anime por separado)
 *
 * Nota: no se usa el slug «bonito» de la portada, se construye título+año igual
 * que en Cuevana/LaMovie; si falla, se cae al buscador del sitio.
 */
var core = require("../lib/core.js");
var family = require("../lib/wpfamily.js");
var subs = require("../lib/subs.js");

var BASE = "https://hackstore.mx";

var CFG = {
  base: BASE,
  api: BASE + "/wp-api/v1",
  name: "Hackstore",
  label: "Hackstore",
  providerId: "hackstore",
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
    searchApi: function (query, postType) {
      return family.searchApi(CFG, query, postType, 1);
    },
    pickEmbeds: function (postId) {
      return family.pickEmbeds(CFG, postId);
    },
  },
};
