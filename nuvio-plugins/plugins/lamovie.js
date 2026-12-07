/**
 * lamovie.js — plugin de Nuvio para https://lamovie.org
 *
 * Misma familia de tema que pelisjuanita: WordPress + API `wp-api/v1`.
 *   /wp-api/v1/search?q=&postType=movies|tvshows|animes   -> { posts:[…] }
 *   /wp-api/v1/single/<tipo>?slug=&postType=              -> ficha con _id
 *   /wp-api/v1/single/episodes/list?_id=&season=          -> episodios con _id
 *   /wp-api/v1/player?postId=<id>&demo=0                  -> { embeds:[…] }
 *   embeds: vimeos.net/embed-….html, videoapp.zip, voe, streamwish, doodstream.
 *
 * El slug del sitio es el título normalizado + año ("venom-el-ultimo-baile-2024"),
 * así que se prueba el slug directo antes de gastar búsquedas.
 */
var core = require("../lib/core.js");
var resolvers = require("../lib/resolvers.js");
var players = require("../lib/players.js");
var subs = require("../lib/subs.js");

var BASE = "https://lamovie.org";
var API = BASE + "/wp-api/v1";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
  Referer: BASE + "/",
};

var TYPES = { movie: ["movies"], series: ["tvshows", "animes"] };

/** "Full HD"/"Dual 1080p"/"REMUX 1080p" -> resolución; si no dice nada, "". */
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

/** El API dice "Full HD"/"Dual 1080p"; si no, la URL manda y Auto -> 1080p. */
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

function slugify(title, year) {
  var slug = core.normalize(title).replace(/\s+/g, "-");
  if (!slug) return "";
  return year ? slug + "-" + year : slug;
}

/* ------------------------------------------------------------------- búsqueda */

function searchApi(query, postType, page) {
  var url =
    API +
    "/search?q=" +
    encodeURIComponent(query) +
    "&page=" +
    (page || 1) +
    (postType ? "&postType=" + encodeURIComponent(postType) : "");
  return core.requestJson(url, { headers: HEADERS, timeout: 13000, retries: 0 }).then(function (json) {
    var posts = (json && json.data && json.data.posts) || [];
    var out = [];
    for (var i = 0; i < posts.length; i++) {
      var post = posts[i] || {};
      if (!post._id || !post.slug) continue;
      if (String(post.type) === "episodes") continue;
      out.push({
        id: String(post._id),
        title: core.cleanTitle(post.title || ""),
        originalTitle: core.cleanTitle(post.original_title || ""),
        slug: post.slug,
        type: String(post.type || "movies"),
        kind: String(post.type) === "movies" ? "movie" : "series",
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

function postFrom(data, postType) {
  if (!data || !data._id) return null;
  return {
    id: String(data._id),
    title: core.cleanTitle(data.title || ""),
    originalTitle: core.cleanTitle(data.original_title || ""),
    slug: data.slug || "",
    type: String(data.type || postType),
    kind: String(data.type || postType) === "movies" ? "movie" : "series",
    year: yearOf(data),
    index: 0,
  };
}

function bySlug(postType, slug) {
  var url = API + "/single/" + postType + "?slug=" + encodeURIComponent(slug) + "&postType=" + postType;
  return core
    .requestJson(url, { headers: HEADERS, timeout: 11000, retries: 0 })
    .then(function (json) {
      return postFrom(json && json.data, postType);
    })
    .catch(function () {
      return null;
    });
}

function findPost(tmdb, isMovie) {
  var titles = core.searchTitles(tmdb);
  var types = isMovie ? TYPES.movie : TYPES.series;
  // Tope global: sin él, 2 tipos x 3 slugs + 4 búsquedas de 11 s podían pasar
  // de 100 s de reloj, y Nuvio corta el provider antes de devolver nada.
  var budget = core.deadline(9000);

  // 1) slug directo: título es + año, luego el título original (es el que usa el sitio).
  var slugs = [];
  for (var s = 0; s < titles.length && slugs.length < 3; s++) {
    var candidate = slugify(titles[s], tmdb.year);
    if (candidate && slugs.indexOf(candidate) === -1) slugs.push(candidate);
  }
  var chain = Promise.resolve(null);
  for (var t = 0; t < types.length; t++) {
    (function (postType) {
      for (var i = 0; i < slugs.length; i++) {
        (function (slug) {
          chain = chain.then(function (hit) {
            if (hit || budget.expired()) return hit || null;
            return budget.guard(bySlug(postType, slug), null);
          });
        })(slugs[i]);
      }
    })(types[t]);
  }

  return chain.then(function (post) {
    if (post) return post;
    // 2) API de búsqueda.
    var found = null;
    var searchChain = Promise.resolve();
    for (var i = 0; i < titles.length && i < 4; i++) {
      (function (query, postType) {
        searchChain = searchChain.then(function () {
          if (found || budget.expired()) return null;
          return budget
            .guard(searchApi(query, postType, 1), [])
            .then(function (posts) {
              found = pickPost(posts || [], tmdb, isMovie);
              return null;
            });
        });
      })(titles[i], types[0]);
    }
    return searchChain.then(function () {
      return found;
    });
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
    for (var i = 0; i < posts.length; i++) {
      var post = posts[i] || {};
      if (!post._id) continue;
      if (Number(post.season_number) === Number(season) && Number(post.episode_number) === Number(episode)) {
        return String(post._id);
      }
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
      // El API lista también su propio reproductor interno
      // (BASE + "/embed.html?..."), que no lo es: sólo devuelve otra página.
      // La implementación de referencia lo excluye igual.
      var absolute = core.absoluteUrl(BASE, target);
      if (!absolute || absolute.indexOf(BASE + "/embed.html") === 0) continue;
      if (seen[absolute]) continue;
      seen[absolute] = true;
      out.push({
        url: absolute,
        lang: langCode(embed.language || embed.lang || embed.legacyLanguageLabel || ""),
        quality: qualityFromText(embed.quality),
        server: String(embed.server || "").trim(),
      });
      if (out.length >= 6) break;
    }
    return out;
  }).catch(function () {
    return [];
  });
}

function resolveEmbeds(embeds) {
  return Promise.all(
    embeds.map(function (item) {
      if (/\.(m3u8|mp4)(\?|$)/i.test(item.url)) {
        return Promise.resolve({
          url: item.url,
          quality: item.quality || core.qualityFromUrl(item.url),
          lang: item.lang,
          server: item.server || "Directo",
          headers: { "User-Agent": core.UA, Referer: BASE + "/" },
        });
      }
      return resolvers.resolveOne(item.url).then(function (result) {
        if (!result || !result.url) return null;
        // vimeos rechaza cualquier Referer (403); sus CDN ya están abiertos.
        if (/vimeos\.|vms\.sh/i.test(result.url) && result.headers) {
          delete result.headers.Referer;
          delete result.headers.Origin;
        }
        result.lang = item.lang;
        if (!result.server) result.server = item.server || resolvers.serverLabel(item.url);
        if (item.quality && /^\d{3,4}p$/.test(item.quality)) result.quality = item.quality;
        return result;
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
  core.log("[LaMovie] petición", mediaType, tmdbId, season, episode);

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return findPost(tmdb, isMovie).then(function (post) {
        if (!post || !post.id) {
          core.log("[LaMovie] sin coincidencia");
          return [];
        }
        core.log("[LaMovie] ficha", post.title || post.slug);
        var idPromise = isMovie ? Promise.resolve(post.id) : episodeId(post.id, t, e);
        return idPromise.then(function (postId) {
          if (!postId) return [];
          return pickEmbeds(postId).then(resolveEmbeds);
        });
      });
    })
    .then(function (list) {
      var streams = [];
      // Latino primero: el API mezcla idiomas y no los ordena.
      var ordered = core.sortByLang(list);
      for (var i = 0; i < ordered.length; i++) {
        var item = ordered[i];
        if (!item || !item.url) continue;
        var quality = item.quality || qualityOf(item.url);
        var server = item.server || resolvers.serverLabel(item.url);
        var lang = players.langLabel(item.lang);
        streams.push(
          core.makeStream(
            "LaMovie · " + server,
            quality + " · " + lang + " · " + server + (isMovie ? "" : " · T" + t + "E" + e),
            item.url,
            quality,
            item.headers || { "User-Agent": core.UA, Referer: BASE + "/" },
            "lamovie"
          )
        );
      }
      var unique = core.dedupe(streams);
      core.log("[LaMovie] streams", unique.length);
      return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, { tmdbId: tmdbId, season: t, episode: e }, 6000);
    })
    .catch(function (err) {
      core.log("[LaMovie] error", err && err.message);
      return [];
    });
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    langCode: langCode,
    slugify: slugify,
    pickPost: pickPost,
    pickEmbeds: pickEmbeds,
    episodeId: episodeId,
  },
};
