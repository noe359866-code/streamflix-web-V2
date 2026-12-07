/**
 * moviemaster.js — plugin de Nuvio para https://demo.moviemaster.lat
 *
 * Cadena:
 *   TMDB -> título -> /search?q= -> /movie/<slug> · /series/<slug>
 *   película: ficha (/movie/<slug>)      -> data-embed + data-pass
 *   serie:    /series/<slug>/season/<s>/episode/<e> -> data-embed
 *   player:   window.PM_UI -> /servers -> /video?...&noiframe=1 -> { url: .m3u8 }
 *
 * Respaldo: si la ficha no publica data-embed se arma el embed con el id de
 * TMDB (https://api.moviemaster.lat/e/movie/<id> y /e/tv/<id>/<s>/<e>).
 */
var core = require("../lib/core.js");
var players = require("../lib/players.js");
var resolvers = require("../lib/resolvers.js");
var subs = require("../lib/subs.js");

var BASE = "https://demo.moviemaster.lat";
var PLAYER_HOST = "https://api.moviemaster.lat";
var HEADERS = {
  "User-Agent": core.UA,
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
};

function kindOf(href) {
  var m = String(href || "").match(/\/(movie|series)\/([^\/?#]+)/i);
  if (!m) return null;
  return { kind: m[1] === "movie" ? "movie" : "series", slug: m[2] };
}

function search(query) {
  return core
    .request(BASE + "/search?q=" + encodeURIComponent(query), { headers: HEADERS, timeout: 16000 })
    .then(function (res) {
      if (!res.ok) return [];
      return core.extractCards(res.text, {
        kindOf: function (href) {
          var k = kindOf(href);
          return k ? k.kind : null;
        },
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
    return budget.guard(search(titles[index++]), []).then(function (results) {
      return core.pickCandidate(results || [], tmdb, isMovie, 40) || step();
    });
  }
  return step();
}

/** data-embed="&lt;iframe src=&#34;...&#34; data-pass=&#34;...&#34;&gt;" */
function parseEmbedAttrs(html) {
  var m = String(html || "").match(/data-embed=["']([\s\S]*?)["']/i);
  if (!m) return null;
  var decoded = m[1]
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*34;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&amp;/g, "&");
  var src = decoded.match(/src=["']([^"']+)["']/i);
  var pass = decoded.match(/data-pass=["']([^"']+)["']/i);
  if (!src) return null;
  return {
    src: src[1].replace(/^https?:\/\/dm-api\.invalid/i, PLAYER_HOST),
    pass: pass ? pass[1] : "",
  };
}

function fetchWatchPage(entry, season, episode) {
  var url;
  if (entry.kind === "movie") url = BASE + entry.path;
  else url = BASE + "/series/" + entry.slug + "/season/" + (season || 1) + "/episode/" + (episode || 1);
  return core.request(url, { headers: HEADERS, timeout: 16000 }).then(function (res) {
    return res.ok ? res.text : "";
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  core.log("[MovieMaster] petición", mediaType, tmdbId, season, episode);

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return findEntry(tmdb, isMovie).then(function (entry) {
        if (!entry) {
          core.log("[MovieMaster] sin coincidencia");
          return [];
        }
        core.log("[MovieMaster] ficha", entry.path);

        return fetchWatchPage(entry, season, episode).then(function (html) {
          var embed = parseEmbedAttrs(html);
          var embedUrl = embed ? embed.src : players.mmEmbedUrl(tmdbId, isMovie ? "movie" : "tv", season, episode);
          if (embedUrl.indexOf("http") !== 0) embedUrl = core.absoluteUrl(BASE, embedUrl);

          return players
            .resolveMovieMaster(embedUrl, tmdbId, isMovie ? "movie" : "tv", season, episode)
            .then(function (list) {
              if (list && list.length) return list;
              // La página del player puede traer embeds de terceros.
              return resolvers.resolveEmbedList([embedUrl], { concurrency: 1, budgetMs: 14000 });
            });
        });
      });
    })
    .then(function (list) {
      var streams = [];
      var ordered = core.sortByLang(list);
      for (var i = 0; i < ordered.length; i++) {
        var item = ordered[i];
        if (!item || !item.url) continue;
        var quality = item.quality || core.qualityFromUrl(item.url);
        var lang = players.langLabel(item.lang);
        streams.push(
          core.makeStream(
            "MovieMaster · " + lang,
            quality + " · " + lang + (isMovie ? "" : " · T" + season + "E" + episode),
            item.url,
            quality,
            item.headers || { "User-Agent": core.UA, Referer: BASE + "/" },
            "moviemaster"
          )
        );
      }
      core.log("[MovieMaster] streams", streams.length);
      var unique = core.dedupe(streams);
      return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, {
        tmdbId: tmdbId,
        season: isMovie ? null : season || 1,
        episode: isMovie ? null : episode || 1,
      }, 6000);
    })
    .catch(function (err) {
      core.log("[MovieMaster] error", err && err.message);
      return [];
    });
}

/** Diagnóstico (sólo dev/live.js): ¿el HTML de búsqueda trae tarjetas? */
function searchProbe(tmdb) {
  var query = (core.searchTitles(tmdb) || [])[0] || "";
  if (!query) return Promise.resolve("sin título que buscar");
  return core.request(BASE + "/search?q=" + encodeURIComponent(query), { headers: HEADERS, timeout: 15000, retries: 0 }).then(function (res) {
    if (!res) return "sin respuesta";
    if (!res.ok) return "HTTP " + res.status;
    var urls = (res.text.match(/\/(movie|series)\//gi) || []).length;
    var t = res.text;
    var sig = [];
    if (/cloudflare|cf-browser|just a moment|attention required/i.test(t)) sig.push("WAF-Cloudflare");
    if (/<script[^>]*>\s*window\.__|__NEXT_DATA__|nuxt/i.test(t)) sig.push("app-JS");
    if (/\/movie\/venom/i.test(t)) sig.push("tiene-slug-venom");
    if (/alt=["'][^"']*Venom/i.test(t)) sig.push("tiene-alt-Venom");
    return "HTTP 200, " + urls + " URLs /movie|/series, " + t.length + " bytes [" + (sig.join(",") || "sin señales") + "]";
  }).catch(function (e) {
    return "error: " + e.message;
  });
}

module.exports = {
  getStreams: getStreams,
  __test: { searchProbe: searchProbe },
  getSubtitles: subs.getSubtitles,
};
