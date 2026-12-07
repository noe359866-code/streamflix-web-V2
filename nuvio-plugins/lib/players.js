/**
 * players.js — resolutores compartidos de los reproductores "propios".
 *
 *  · Página tipo vidurl / embed69: lista cifrada `let dataLink = [...]` con
 *    AES-256-CBC; clave = SHA-256(LINK_CHALLENGE + LINK_SALT) (formato 2026-11)
 *    o PoW clásico SHA-256(challenge+nonce) con `difficulty` ceros (legacy).
 *    El descifrado vive en resolvers.js para no duplicar la lógica.
 *  · Página MovieMaster: `window.PM_UI` -> /servers -> /video?...&noiframe=1.
 */

var core = require("./core.js");
var resolvers = require("./resolvers.js");

/* ---------------------------------------------------------- embed69 / vidurl */

/** Pide la página del player y devuelve los HLS ya resueltos. */
function resolveVidurlPage(url) {
  return resolvers.resolveVidurlPage(url, { concurrency: 4, budgetMs: 18000 }).then(function (list) {
    return list || [];
  });
}

/* ------------------------------------------------------------- MovieMaster */

var MM_API = "https://api.moviemaster.lat";

function mmParams(tmdbId, mediaType, season, episode) {
  var p = "tmdb=" + encodeURIComponent(tmdbId) + "&type=" + (mediaType === "tv" ? "tv" : "movie");
  if (mediaType === "tv") {
    p += "&season=" + encodeURIComponent(season || 1) + "&episode=" + encodeURIComponent(episode || 1);
  }
  return p;
}

function mmEmbedUrl(tmdbId, mediaType, season, episode) {
  if (mediaType === "tv") {
    return MM_API + "/e/tv/" + encodeURIComponent(tmdbId) + "/" + (season || 1) + "/" + (episode || 1);
  }
  return MM_API + "/e/movie/" + encodeURIComponent(tmdbId);
}

/** Descubre un iframe de player con PM_UI y devuelve los streams desde /video. */
function resolveMovieMaster(embedUrl, tmdbId, mediaType, season, episode) {
  var headers = {
    "User-Agent": core.UA,
    Referer: embedUrl,
    "Sec-Fetch-Dest": "iframe",
    "Sec-Fetch-Mode": "navigate",
  };

  return core
    .request(embedUrl, { headers: headers, timeout: 14000 })
    .then(function (res) {
      if (!res || !res.text) return [];
      var uiMatch =
        res.text.match(/window\.PM_UI\s*=\s*['"]([^'"]+)['"]/) || res.text.match(/PM_UI\s*=\s*['"]([^'"]+)['"]/);
      if (!uiMatch) return [];
      var ui = uiMatch[1];
      var serversUrl =
        MM_API + "/servers?" + mmParams(tmdbId, mediaType, season, episode) + "&ui=" + encodeURIComponent(ui);

      return core
        .requestJson(serversUrl, { headers: core.merge(headers, { Accept: "application/json" }), timeout: 14000 })
        .then(function (data) {
          var servers = (data && data.servers) || [];
          if (!servers.length) return [];
          var picked = [];
          for (var i = 0; i < servers.length && picked.length < 8; i++) {
            var server = servers[i] || {};
            if (!server.id) continue;
            picked.push(server);
          }
          return Promise.all(
            picked.map(function (server, index) {
              var videoUrl =
                MM_API +
                "/video?" +
                mmParams(tmdbId, mediaType, season, episode) +
                "&embed=" +
                encodeURIComponent(server.id) +
                "&noiframe=1&r=1";
              return core
                .requestJson(videoUrl, { headers: core.merge(headers, { Accept: "application/json" }), timeout: 12000 })
                .then(function (json) {
                  if (!json || !json.url) return null;
                  return {
                    url: json.url,
                    lang: String(server.lang || "").toUpperCase(),
                    quality: json.quality || core.qualityFromUrl(json.url),
                    server: "MovieMaster · " + (server.lang || "Online") + " " + (index + 1),
                  };
                })
                .catch(function () {
                  return null;
                });
            })
          ).then(function (list) {
            return list.filter(Boolean);
          });
        });
    })
    .catch(function () {
      return [];
    });
}

/* -------------------------------------------------------------- utilidades */

var LANG_ORDER = { LAT: 0, LATINO: 0, ESP: 1, CASTELLANO: 1, SUB: 2, VOSE: 3, ENG: 4, EN: 4 };

function langRank(lang) {
  var key = String(lang || "").toUpperCase();
  return LANG_ORDER[key] === undefined ? 9 : LANG_ORDER[key];
}

function langLabel(lang) {
  var key = String(lang || "").toUpperCase();
  if (key === "LAT" || key === "LATINO") return "Latino";
  if (key === "ESP" || key === "CASTELLANO") return "Castellano";
  if (key === "SUB" || key === "VOSE") return "Subtitulado";
  if (key === "ENG" || key === "EN") return "Inglés";
  return key || "Online";
}

module.exports = {
  resolveVidurlPage: resolveVidurlPage,
  resolveMovieMaster: resolveMovieMaster,
  mmEmbedUrl: mmEmbedUrl,
  langRank: langRank,
  langLabel: langLabel,
  resolvers: resolvers,
};
