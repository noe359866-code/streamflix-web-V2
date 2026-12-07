/**
 * flixlatam.js — plugin de Nuvio para https://flixlatam.com
 *
 * Cadena:
 *   TMDB -> título es-MX -> /search?s= -> /pelicula|serie|anime/<slug>
 *   película: ficha -> iframe /vidurl/<id>/ (o embed externo: embed69, VOE…)
 *             -> dataLink cifrado AES-256-CBC -> embeds -> HLS
 *   serie:    /api/episodio/<tipo>/<slug>/<s>/<e> -> html -> iframe -> idem
 */
var core = require("../lib/core.js");
var players = require("../lib/players.js");
var resolvers = require("../lib/resolvers.js");
var subs = require("../lib/subs.js");

var BASE = "https://flixlatam.com";

var HEADERS = {
  "User-Agent": core.UA,
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
};

function kindOf(href) {
  var m = String(href || "").match(/\/(pelicula|serie|anime)\/([^\/?#]+)/i);
  if (!m) return null;
  return { kind: m[1] === "pelicula" ? "movie" : "series", slug: m[2], subKind: m[1].toLowerCase() };
}

function search(query) {
  return core
    .request(BASE + "/search?s=" + encodeURIComponent(query), { headers: HEADERS, timeout: 16000 })
    .then(function (res) {
      if (!res.ok) return [];
      return core.extractCards(res.text, {
        kindOf: function (href) {
          var k = kindOf(href);
          return k ? k.kind : null;
        },
      }).map(function (card) {
        var k = kindOf(card.path);
        card.subKind = k ? k.subKind : "serie";
        return card;
      });
    })
    .catch(function () {
      return [];
    });
}

function findEntry(tmdb, isMovie) {
  var titles = core.searchTitles(tmdb);
  var index = 0;

  var budget = core.deadline(9000);
  function step() {
    if (index >= titles.length || budget.expired()) return Promise.resolve(null);
    var query = titles[index++];
    return budget.guard(search(query), []).then(function (results) {
      core.log("[FlixLatam] búsqueda", query, "->", (results || []).length);
      return core.pickCandidate(results || [], tmdb, isMovie, 40) || step();
    });
  }

  return step();
}

function iframesOf(html, base) {
  var out = [];
  var re = /<iframe[^>]+(?:data-src|src)=["']([^"']+)["']/gi;
  var m;
  while ((m = re.exec(String(html || ""))) !== null) {
    var url = core.decodeEntities(m[1]);
    if (!url || /^about:|^javascript:/i.test(url)) continue;
    url = core.absoluteUrl(base, url);
    if (out.indexOf(url) === -1) out.push(url);
  }
  return out;
}

function seriesHtml(entry, season, episode) {
  var type = entry.subKind === "anime" ? "anime" : "serie";
  var api =
    BASE +
    "/api/episodio/" +
    type +
    "/" +
    encodeURIComponent(entry.slug) +
    "/" +
    encodeURIComponent(season) +
    "/" +
    encodeURIComponent(episode);

  return core
    .request(api, {
      headers: core.merge(HEADERS, {
        Referer: BASE + "/" + type + "/" + entry.slug,
        Accept: "application/json",
      }),
      timeout: 16000,
    })
    .then(function (res) {
      if (res.ok && res.text) {
        try {
          var json = JSON.parse(res.text);
          if (json && json.success && json.html) return json.html;
        } catch (e) {}
      }
      var page =
        BASE +
        "/" +
        type +
        "/" +
        encodeURIComponent(entry.slug) +
        "/temporada/" +
        season +
        "/capitulo/" +
        episode +
        "/";
      return core.request(page, { headers: HEADERS, timeout: 16000 }).then(function (pageRes) {
        return pageRes.ok ? pageRes.text : "";
      });
    })
    .catch(function () {
      return "";
    });
}

function streamsFrom(pageHtml) {
  if (!pageHtml) return Promise.resolve([]);

  // 1) Player cifrado servido en la propia página (vidurl / embed69 inline).
  if (pageHtml.indexOf("dataLink") !== -1) {
    var embeds = resolvers.parseVidurlPage(pageHtml);
    if (embeds.length) {
      var links = [];
      for (var i = 0; i < embeds.length; i++) {
        if (links.indexOf(embeds[i].link) === -1) links.push(embeds[i].link);
      }
      return resolvers.resolveEmbedList(links, { concurrency: 4, budgetMs: 18000 });
    }
  }

  // 2) iframes normales o páginas vidurl aparte.
  return resolvers.resolveEmbedList(iframesOf(pageHtml, BASE), { concurrency: 4, budgetMs: 20000 });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  core.log("[FlixLatam] petición", mediaType, tmdbId, season, episode);

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return findEntry(tmdb, isMovie).then(function (entry) {
        if (!entry) {
          core.log("[FlixLatam] sin coincidencia en el sitio");
          return [];
        }
        core.log("[FlixLatam] ficha", entry.path, entry.title);

        var htmlPromise;
        if (isMovie) {
          htmlPromise = core.request(BASE + entry.path, { headers: HEADERS, timeout: 18000 }).then(function (res) {
            return res.ok ? res.text : "";
          });
        } else {
          htmlPromise = seriesHtml(entry, season || 1, episode || 1);
        }

        return htmlPromise.then(streamsFrom).then(function (resolved) {
          var streams = [];
          var ordered = core.sortByLang(resolved);
          for (var i = 0; i < ordered.length; i++) {
            var item = ordered[i];
            if (!item || !item.url) continue;
            var quality = item.quality || core.qualityFromUrl(item.url);
            var server = item.server || resolvers.serverLabel(item.url);
            streams.push(
              core.makeStream(
                "FlixLatam · " + server,
                quality + " · " + server + (isMovie ? "" : " · T" + season + "E" + episode),
                item.url,
                quality,
                item.headers,
                "flixlatam"
              )
            );
          }
          core.log("[FlixLatam] streams", streams.length);
          var unique = core.dedupe(streams);
          return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, {
            tmdbId: tmdbId,
            season: isMovie ? null : season || 1,
            episode: isMovie ? null : episode || 1,
          }, 6000);
        });
      });
    })
    .catch(function (err) {
      core.log("[FlixLatam] error", err && err.message);
      return [];
    });
}

/** Diagnóstico (sólo dev/live.js): ¿el sitio devuelve tarjetas o un WAF? */
function searchProbe(tmdb) {
  var query = (core.searchTitles(tmdb) || [])[0] || "";
  if (!query) return Promise.resolve("sin título que buscar");
  return core.request(BASE + "/search?s=" + encodeURIComponent(query), { headers: HEADERS, timeout: 15000, retries: 0 }).then(function (res) {
    if (!res) return "sin respuesta";
    if (!res.ok) return "HTTP " + res.status;
    var cards = (res.text.match(/\/(pelicula|serie|anime)\//gi) || []).length;
    var waf = /cloudflare|just a moment|attention required/i.test(res.text);
    return "HTTP 200, " + cards + " enlaces" + (waf ? " [WAF]" : "");
  }).catch(function (e) {
    return "error: " + e.message;
  });
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    searchProbe: searchProbe,
  },
};
