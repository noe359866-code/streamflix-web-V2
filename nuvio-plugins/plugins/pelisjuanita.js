/**
 * pelisjuanita.js — plugin de Nuvio para https://pelisjuanita.org
 *
 * La web expone su propio API REST (es la misma familia de LaMovie):
 *   /api/rest/v1/search?q=                          -> items con slug/kind/tmdb_id
 *   /api/rest/v1/content/<movie|series>/<slug>      -> ficha (item.player_url)
 *   /api/rest/v1/episodes?item_id=<id>&season=<n>   -> episodios con player_url
 *   player https://videoapp.mov/e/...               -> iframe (Vimeos / VideoAPI / MovieMaster)
 *   luego /api/rest/v1/player?... si la ficha publica ese endpoint.
 */
var core = require("../lib/core.js");
var players = require("../lib/players.js");
var resolvers = require("../lib/resolvers.js");
var subs = require("../lib/subs.js");

var BASE = "https://pelisjuanita.org";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
  Referer: BASE + "/",
};

function siteKind(kind) {
  var value = String(kind || "").toLowerCase();
  return value.indexOf("serie") === 0 ? "series" : "movie";
}

function parseItems(json) {
  var items = (json && (json.items || (json.data && json.data.items))) || [];
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i] || {};
    if (!item.slug) continue;
    out.push({
      title: core.cleanTitle(item.title || item.name || ""),
      kind: siteKind(item.kind || item.type),
      slug: item.slug,
      id: item.catalog_item_id || null,
      tmdbId: item.tmdb_id || null,
      year: parseInt(item.year, 10) || core.yearOf(item.release_date || item.first_air_date),
      path: item.url || "",
    });
  }
  return out;
}

function search(query) {
  var url = BASE + "/api/rest/v1/search?q=" + encodeURIComponent(query);
  return core
    .requestJson(url, { headers: HEADERS, timeout: 15000 })
    .then(function (json) {
      return parseItems(json);
    })
    .catch(function () {
      return [];
    });
}

function findEntry(tmdbId, tmdb, isMovie) {
  // El API devuelve tmdb_id: coincidencia exacta si existe.
  var titles = core.searchTitles(tmdb);
  var index = 0;

  var budget = core.deadline(9000);
  function step() {
    if (index >= titles.length || budget.expired()) return Promise.resolve(null);
    return budget.guard(search(titles[index++]), []).then(function (items) {
      var exact = null;
      for (var i = 0; i < items.length; i++) {
        if (String(items[i].tmdbId) === String(tmdbId)) {
          exact = items[i];
          break;
        }
      }
      return exact || core.pickCandidate(items, tmdb, isMovie, 40) || step();
    });
  }

  return step();
}

function fetchContent(entry) {
  var url = BASE + "/api/rest/v1/content/" + entry.kind + "/" + encodeURIComponent(entry.slug);
  return core.requestJson(url, { headers: HEADERS, timeout: 18000 }).then(function (json) {
    if (!json) return null;
    var item = json.item || json;
    return {
      id: item.catalog_item_id || entry.id,
      playerUrl: item.player_url || "",
      raw: json,
      item: item,
    };
  });
}

function fetchEpisode(entry, content, season, episode) {
  var itemId = (content && content.id) || entry.id;
  if (!itemId) return Promise.resolve("");
  var url =
    BASE +
    "/api/rest/v1/episodes?item_id=" +
    encodeURIComponent(itemId) +
    "&season=" +
    encodeURIComponent(season || 1) +
    "&limit=60&page=1";
  return core.requestJson(url, { headers: HEADERS, timeout: 18000 }).then(function (json) {
    var eps = (json && json.episodes) || [];
    for (var i = 0; i < eps.length; i++) {
      var ep = eps[i] || {};
      if (Number(ep.season) === Number(season) && Number(ep.episode) === Number(episode) && ep.player_url) {
        return ep.player_url;
      }
    }
    for (var k = 0; k < eps.length; k++) {
      if (Number(eps[k].episode) === Number(episode) && eps[k].player_url) return eps[k].player_url;
    }
    return "";
  });
}

/** Busca iframes y también claves JSON con embeds en la página del player. */
function embedsOf(html, pageUrl) {
  var found = [];
  var re = /<iframe[^>]+(?:data-src|src)=["']([^"']+)["']/gi;
  var m;
  while ((m = re.exec(String(html || ""))) !== null) {
    var url = core.decodeEntities(m[1]);
    if (!url || /^about:|^javascript:/i.test(url)) continue;
    url = core.absoluteUrl(pageUrl || BASE, url);
    if (found.indexOf(url) === -1) found.push(url);
  }
  var jsonRe = /"(?:url|embed|iframe|player|file)"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/gi;
  while ((m = jsonRe.exec(String(html || ""))) !== null) {
    var candidate = m[1].replace(/\\\//g, "/");
    if (/\.(m3u8|mp4)/i.test(candidate)) {
      if (found.indexOf(candidate) === -1) found.push(candidate);
    }
  }
  return found;
}

/**
 * Hosts que necesitan un flujo propio (no basta con leer iframes del HTML).
 * videoapp.mov: iframe -> vimeos -> formulario #playback por POST -> m3u8, y el
 * CDN puede exigir la cabecera X-XVS-Playback. Si se resolviera "a mano" aquí
 * se perderían el POST y la credencial, y el stream daría 403.
 */
var DEDICATED = /videoapp\.(mov|zip)|vimeus\.|vimeos\./i;

function playerStreams(playerUrl, referer) {
  if (!playerUrl) return Promise.resolve([]);
  if (DEDICATED.test(playerUrl)) {
    return resolvers.resolveOne(playerUrl).then(function (one) {
      return one ? [one] : [];
    });
  }
  var headers = { "User-Agent": core.UA, Referer: referer || BASE + "/" };
  return core.request(playerUrl, { headers: headers, timeout: 16000 }).then(function (res) {
    if (!res || !res.text) return [];
    var direct = resolvers.collectMedia(res.text, playerUrl);
    if (direct.length) {
      return resolvers.resolveEmbedList(direct.slice(0, 2), { concurrency: 2, budgetMs: 12000 });
    }
    var embeds = embedsOf(res.text, playerUrl);
    if (!embeds.length) return [];
    return resolvers.resolveEmbedList(embeds, { concurrency: 4, budgetMs: 18000 });
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  core.log("[PelisJuanita] petición", mediaType, tmdbId, season, episode);

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return findEntry(tmdbId, tmdb, isMovie).then(function (entry) {
        if (!entry) {
          core.log("[PelisJuanita] sin coincidencia");
          return [];
        }
        return fetchContent(entry).then(function (content) {
          var playerUrl = content ? content.playerUrl : "";
          if (isMovie) {
            return playerStreams(playerUrl, BASE + entry.path).then(build);
          }
          return fetchEpisode(entry, content, season, episode).then(function (episodePlayer) {
            var target = episodePlayer || playerUrl;
            return playerStreams(target, BASE + entry.path).then(build);
          });
        });
      });
    })
    .catch(function (err) {
      core.log("[PelisJuanita] error", err && err.message);
      return [];
    });

  function build(list) {
    var streams = [];
    var ordered = core.sortByLang(list);
    for (var i = 0; i < ordered.length; i++) {
      var item = ordered[i];
      if (!item || !item.url) continue;
      var quality = item.quality || core.qualityFromUrl(item.url);
      var server = item.server || players.resolvers.serverLabel(item.url);
      streams.push(
        core.makeStream(
          "PelisJuanita · " + server,
          quality + " · " + server + (isMovie ? "" : " · T" + season + "E" + episode),
          item.url,
          quality,
          item.headers,
          "pelisjuanita"
        )
      );
    }
    core.log("[PelisJuanita] streams", streams.length);
    var unique = core.dedupe(streams);
    return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, {
      tmdbId: tmdbId,
      season: isMovie ? null : season || 1,
      episode: isMovie ? null : episode || 1,
    }, 6000);
  }
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
};
