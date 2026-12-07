/**
 * cuevana.js — plugin de Nuvio para https://cuevanas3.pro (Cuevana 3)
 *
 * El tema actual es WordPress + API propia (`/wp-api/v1`), sin cifrado:
 *   /search?keyword=<q>                              -> HTML de respaldo
 *   /wp-api/v1/search?q=&postType=&page=             -> { posts:[{_id,title,slug,type,…}] }
 *   /wp-api/v1/single/<tipo>?slug=&postType=         -> ficha con _id
 *   /wp-api/v1/single/episodes/list?_id=&season=     -> episodios con _id
 *   /wp-api/v1/player?postId=<id>&demo=0             -> { embeds:[{url,language,quality,server}] }
 *   Los embeds son player.php?t=…&server=vimeos|videoapp (comprobado en vivo),
 *   vimeos.net/embed-…, videoapp.zip, voe, streamwish… y los resuelve
 *   lib/resolvers.js. OJO: player.php NO devuelve `var url='…'`; sirve el
 *   reproductor (iframe o el intersticial #playback de vimeos), por eso la
 *   resolución se delega a los resolvers por host/`server=` en vez de buscar
 *   esa variable aquí.
 *
 * El código de TMDB solo se usa para títulos y año; todo lo demás viene del API
 * del sitio. Los torrents (`downloads`) se ignoran a propósito.
 */
var core = require("../lib/core.js");
var resolvers = require("../lib/resolvers.js");
var players = require("../lib/players.js");
var subs = require("../lib/subs.js");

var BASE = "https://cuevanas3.pro";
var API = BASE + "/wp-api/v1";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
  Referer: BASE + "/",
};

var TYPES = { movie: ["movies"], series: ["tvshows", "animes"] };
var PERMALINK = { movies: "peliculas", tvshows: "series", animes: "animes", episodes: "episodio" };

/** "Full HD" = 1080p; "HD" = 720p; "4K"… si no dice nada, "" para que mande la URL. */
function qualityFromText(value) {
  var text = String(value || "").toLowerCase();
  if (/4k|2160/.test(text)) return "4K";
  var num = text.match(/(\d{3,4})p/);
  if (num) return num[1] + "p";
  if (/full ?hd|fhd|1080/.test(text)) return "1080p";
  if (/\bhd\b|720/.test(text)) return "720p";
  if (/\bsd\b|480/.test(text)) return "480p";
  return "";
}

/** El API dice "Full HD"/"1080p"; si no, la URL manda y Auto -> 1080p. */
function qualityOf(url) {
  var q = core.qualityFromUrl(url);
  return q === "Auto" ? "1080p" : q;
}

function langCode(value) {
  var text = core.normalize(value);
  if (/latino|latam|\blat\b/.test(text)) return "LAT";
  if (/castellano|castelano|espana/.test(text)) return "ESP";
  if (/subtitulad|\bsub\b|vose/.test(text)) return "SUB";
  if (/ingl|english/.test(text)) return "ENG";
  return "";
}

function yearOf(post) {
  var m = String((post && post.release_date) || "").match(/^(\d{4})/);
  if (m) return parseInt(m[1], 10);
  return core.yearOf((post && post.title) || "");
}

/* ------------------------------------------------------------------- búsqueda */

function searchApi(query, postTypes, page) {
  var type = (postTypes || []).join(",");
  var url =
    API +
    "/search?q=" +
    encodeURIComponent(query) +
    "&page=" +
    (page || 1) +
    (type ? "&postType=" + encodeURIComponent(type) : "");
  return core.requestJson(url, { headers: HEADERS, timeout: 13000, retries: 0 }).then(function (json) {
    var posts = (json && json.data && json.data.posts) || [];
    var out = [];
    for (var i = 0; i < posts.length; i++) {
      var post = posts[i] || {};
      if (!post._id || !post.slug) continue;
      var kind = String(post.type || "");
      if (kind === "episodes") continue;
      out.push({
        id: String(post._id),
        title: core.cleanTitle(post.title || ""),
        originalTitle: core.cleanTitle(post.original_title || ""),
        slug: post.slug,
        type: kind || "movies",
        kind: kind === "movies" ? "movie" : "series",
        year: yearOf(post),
        index: i,
      });
    }
    return out;
  }).catch(function () {
    return [];
  });
}

function scoreOf(post, tmdb, isMovie) {
  var names = [post.title, post.originalTitle].filter(Boolean);
  var score = -1;
  for (var i = 0; i < (tmdb.titles || []).length; i++) {
    for (var n = 0; n < names.length; n++) {
      var candidate = core.normalize(names[n]);
      var target = core.normalize(tmdb.titles[i]);
      if (!candidate || !target) continue;
      var current = 0;
      if (candidate === target) current = 100;
      else if (candidate.indexOf(target) === 0 || target.indexOf(candidate) === 0) current = 60;
      else if (candidate.indexOf(target) >= 0 || target.indexOf(candidate) >= 0) current = 40;
      if (current > score) score = current;
    }
  }
  if (score <= 0) return -1;
  if (tmdb.year && post.year) {
    var diff = Math.abs(tmdb.year - post.year);
    if (diff === 0) score += 60;
    else if (diff === 1) score += 30;
    else if (diff > 2) score -= 40;
  }
  if (isMovie && post.kind !== "movie") score -= 25;
  if (!isMovie && post.kind !== "series") score -= 25;
  score += Math.max(0, 10 - (post.index || 0));
  return score;
}

function pickPost(posts, tmdb, isMovie) {
  var best = null;
  var bestScore = 0;
  for (var i = 0; i < (posts || []).length; i++) {
    var score = scoreOf(posts[i], tmdb, isMovie);
    if (score > bestScore) {
      bestScore = score;
      best = posts[i];
    }
  }
  return bestScore >= 60 ? best : null;
}

function parseSearchHtml(html, isMovie) {
  var re = /<a[^>]+href="[^"]*\/(peliculas|series|animes)\/([^"\/]+)"[^>]*>([\s\S]{0,160}?)<\/a>/gi;
  var m;
  var out = [];
  var seen = {};
  while ((m = re.exec(String(html || ""))) !== null) {
    var kind = m[1] === "peliculas" ? "movie" : "series";
    if (isMovie && kind !== "movie") continue;
    if (!isMovie && kind !== "series") continue;
    if (seen[m[2]]) continue;
    seen[m[2]] = true;
    out.push({ id: "", title: core.cleanTitle(core.stripTags(m[3] || "")), slug: m[2], type: m[1], kind: kind, year: core.yearOf(m[3]), index: out.length });
  }
  return out;
}

function findPost(tmdb, isMovie) {
  var titles = core.searchTitles(tmdb).slice(0, 4);
  var types = isMovie ? TYPES.movie : TYPES.series;
  var found = null;
  var chain = Promise.resolve();
  var budget = core.deadline(9000);

  for (var i = 0; i < titles.length; i++) {
    (function (query) {
      chain = chain.then(function () {
        if (found || budget.expired()) return null;
        return budget
          .guard(searchApi(query, types, 1), [])
          .then(function (posts) {
            found = pickPost(posts || [], tmdb, isMovie);
            return null;
          });
      });
    })(titles[i]);
  }

  return chain.then(function () {
    if (found) return found;
    if (!titles.length) return null;
    // Respaldo: el HTML de búsqueda del tema (mismos slugs, sin el API).
    return core
      .request(BASE + "/search?keyword=" + encodeURIComponent(titles[0]), { headers: HEADERS, timeout: 13000 })
      .then(function (res) {
        var posts = res.ok ? parseSearchHtml(res.text, isMovie) : [];
        return pickPost(posts, tmdb, isMovie);
      })
      .catch(function () {
        return null;
      });
  });
}

/** Primero por slug (una petición), luego por el buscador. */
function resolvePost(tmdb, isMovie) {
  var year = tmdb.year || "";
  var slug = core.normalize((tmdb.titles || [])[0] || "").replace(/\s+/g, "-");
  var types = isMovie ? ["movies"] : ["tvshows", "animes"];
  if (!slug) return findPost(tmdb, isMovie);

  var chain = Promise.resolve(null);
  for (var i = 0; i < types.length; i++) {
    (function (postType) {
      chain = chain.then(function (hit) {
        if (hit) return hit;
        var candidates = [slug + (year ? "-" + year : ""), slug];
        var inner = Promise.resolve(null);
        for (var c = 0; c < candidates.length; c++) {
          (function (candidate) {
            inner = inner.then(function (post) {
              if (post) return post;
              var url = API + "/single/" + postType + "?slug=" + encodeURIComponent(candidate) + "&postType=" + postType;
              return core.requestJson(url, { headers: HEADERS, timeout: 11000, retries: 0 }).then(function (json) {
                var data = (json && json.data) || null;
                if (!data || !data._id) return null;
                return {
                  id: String(data._id),
                  title: core.cleanTitle(data.title || ""),
                  originalTitle: core.cleanTitle(data.original_title || ""),
                  slug: data.slug || candidate,
                  type: data.type || postType,
                  kind: postType === "movies" ? "movie" : "series",
                  year: yearOf(data),
                  index: 0,
                };
              }).catch(function () {
                return null;
              });
            });
          })(candidates[c]);
        }
        return inner;
      });
    })(types[i]);
  }

  return chain.then(function (post) {
    return post || findPost(tmdb, isMovie);
  });
}

/* ------------------------------------------------------------------ episodios */

function episodeId(seriesId, season, episode) {
  var url =
    API +
    "/single/episodes/list?_id=" +
    encodeURIComponent(seriesId) +
    "&season=" +
    encodeURIComponent(season) +
    "&page=1&postsPerPage=60";
  return core.requestJson(url, { headers: HEADERS, timeout: 13000, retries: 0 }).then(function (json) {
    var posts = (json && json.data && json.data.posts) || [];
    var fallback = "";
    for (var i = 0; i < posts.length; i++) {
      var post = posts[i] || {};
      if (!post._id) continue;
      if (Number(post.season_number) === Number(season) && Number(post.episode_number) === Number(episode)) {
        return String(post._id);
      }
      if (!fallback) fallback = String(post._id);
    }
    return "";
  }).catch(function () {
    return "";
  });
}

/* -------------------------------------------------------------- reproductores */

function pickEmbeds(postId) {
  var url = API + "/player?postId=" + encodeURIComponent(postId) + "&demo=0";
  return core.requestJson(url, { headers: HEADERS, timeout: 13000, retries: 0 }).then(function (json) {
    var list = (json && json.data && json.data.embeds) || [];
    var out = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var embed = list[i] || {};
      var target = embed.url || embed.link || "";
      if (!target || /^magnet:/i.test(target)) continue;
      if (seen[target]) continue;
      seen[target] = true;
      out.push({
        url: core.absoluteUrl(BASE, target),
        lang: langCode(embed.language || embed.lang || embed.legacyLanguageLabel || ""),
        quality: qualityFromText(embed.quality),
        server: String(embed.server || "").trim(),
        subtitle: !!embed.subtitle,
      });
      if (out.length >= 6) break;
    }
    return out;
  }).catch(function () {
    return [];
  });
}

/**
 * player.php?t=… devuelve la página del reproductor, no una variable `url`.
 * Comprobado en vivo (2026-12): no hay `var url='…'`; lo que hay es un iframe o
 * directamente la URL del host de vídeo. Además videoapp.mov/vimeos necesitan
 * su propio flujo (POST del intersticial + cabecera X-XVS-Playback), así que
 * esos hosts se dejan tal cual para que los resuelva lib/resolvers.js.
 */
var DEDICATED_HOST = /videoapp\.(mov|zip)|vimeos\.|vimeus\./i;

/**
 * Primera URL del HTML que apunte a un host de vídeo conocido.
 *
 * El host tiene que ser su propio segmento: si se deja `[^\s"'<>\\]+` delante
 * del grupo, el `+` se come el host entero y el grupo de hosts no coincide
 * nunca (comprobado: devolvía null con `https://voe.sx/e/abc`).
 * El cierre se corta además en `()` para no arrastrar el final del JS.
 */
var HOST_HINT =
  /https?:\/\/(?:[a-z0-9-]+\.)*(?:voe|streamwish|hlswish|filemoon|vidhide|streamtape|dood|uqload|vimeos|vimeus|mixdrop|vidara|vibuxer|videoapp|waaw|netu)\.[a-z]{2,}(?::\d+)?\/[^\s"'<>()\\]*/i;

function unwrapPlayer(item) {
  var target = item.url;
  if (!/player\.php|\/e\/|embed/i.test(target) || /\.(m3u8|mp4)/i.test(target)) {
    return Promise.resolve(item);
  }
  // Hosts con flujo propio: resolverlos directamente, sin desenvolver aquí.
  if (DEDICATED_HOST.test(target)) {
    return Promise.resolve(item);
  }
  return core
    .request(target, { headers: core.merge(HEADERS, { Accept: "text/html", Referer: BASE + "/" }), timeout: 13000, retries: 0 })
    .then(function (res) {
      if (!res.ok || !res.text) return item;
      var html = res.text;
      var m = html.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/);
      if (m) return core.merge(item, { url: core.absoluteUrl(target, m[1]) });

      // 1) iframe real (se ignoran los del propio site/chrome del player).
      var iframeRe = /<iframe[^>]+(?:data-src|src)=["']([^"']+)["']/gi;
      var hit;
      while ((hit = iframeRe.exec(html)) !== null) {
        var src = core.absoluteUrl(target, core.decodeEntities(hit[1]));
        if (!src || /^about:|^javascript:/i.test(src)) continue;
        if (/cuevanas3\.|cuevana/i.test(src)) continue;
        return core.merge(item, { url: src });
      }

      // 2) primera URL de un host de vídeo presente en el JS de la página.
      var direct = html.replace(/\\\//g, "/").match(HOST_HINT);
      if (direct) {
        var candidate = direct[0];
        if (/\.(m3u8|mp4)/i.test(candidate)) {
          return core.merge(item, { url: candidate, direct: true });
        }
        return core.merge(item, { url: candidate });
      }
      return item;
    })
    .catch(function () {
      return item;
    });
}

function resolveEmbeds(embeds) {
  return Promise.all(
    embeds.map(function (item) {
      return unwrapPlayer(item).then(function (unwrapped) {
        if (/\.(m3u8|mp4)(\?|$)/i.test(unwrapped.url)) {
          return {
            url: unwrapped.url,
            quality: unwrapped.quality || core.qualityFromUrl(unwrapped.url),
            lang: unwrapped.lang,
            server: unwrapped.server || "Directo",
            headers: { "User-Agent": core.UA, Referer: BASE + "/" },
          };
        }
        return resolvers.resolveOne(unwrapped.url).then(function (result) {
          if (!result || !result.url) return null;
          if (/vimeos\.|vms\.sh/i.test(result.url) && result.headers) {
            delete result.headers.Referer;
            delete result.headers.Origin;
          }
          result.lang = unwrapped.lang;
          if (!result.server) result.server = unwrapped.server || resolvers.serverLabel(unwrapped.url);
          if (unwrapped.quality && /^\d{3,4}p$/.test(unwrapped.quality)) result.quality = unwrapped.quality;
          return result;
        });
      });
    })
  ).then(function (list) {
    return list.filter(Boolean);
  });
}

/* ------------------------------------------------------------------ getStreams */

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  var t = isMovie ? null : parseInt(season, 10) || 1;
  var e = isMovie ? null : parseInt(episode, 10) || 1;
  core.log("[Cuevana] petición", mediaType, tmdbId, season, episode);

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return resolvePost(tmdb, isMovie).then(function (post) {
        if (!post || !post.id) {
          core.log("[Cuevana] sin coincidencia");
          return [];
        }
        core.log("[Cuevana] ficha", post.title || post.slug);
        var idPromise = isMovie ? Promise.resolve(post.id) : episodeId(post.id, t, e);
        return idPromise.then(function (postId) {
          if (!postId) return [];
          return pickEmbeds(postId).then(resolveEmbeds);
        });
      });
    })
    .then(function (list) {
      var streams = [];
      var ordered = core.sortByLang(list);
      for (var i = 0; i < ordered.length; i++) {
        var item = ordered[i];
        if (!item || !item.url) continue;
        var quality = item.quality || qualityOf(item.url);
        var server = item.server || resolvers.serverLabel(item.url);
        var lang = players.langLabel(item.lang);
        streams.push(
          core.makeStream(
            "Cuevana3 · " + server,
            quality + " · " + lang + " · " + server + (isMovie ? "" : " · T" + t + "E" + e),
            item.url,
            quality,
            item.headers || { "User-Agent": core.UA, Referer: BASE + "/" },
            "cuevana"
          )
        );
      }
      var unique = core.dedupe(streams);
      core.log("[Cuevana] streams", unique.length);
      return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, { tmdbId: tmdbId, season: t, episode: e }, 6000);
    })
    .catch(function (err) {
      core.log("[Cuevana] error", err && err.message);
      return [];
    });
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    langCode: langCode,
    pickPost: pickPost,
    parseSearchHtml: parseSearchHtml,
    pickEmbeds: pickEmbeds,
    unwrapPlayer: unwrapPlayer,
    episodeId: episodeId,
  },
};
