/**
 * wpfamily.js — implementación compartida de los sitios WordPress + `wp-api/v1`.
 *
 * Hackstore, Gnula, Cinecalidad, Cuevana 3, LaMovie y PelisJuanita salen del
 * mismo tema: la API es idéntica y sólo cambian el dominio y el catálogo.
 * Tenerla una vez evita seis copias del mismo parser (y seis sitios donde
 * arreglar el mismo bug).
 *
 * Cadena verificada contra los sitios reales:
 *   /wp-api/v1/search?q=&page=&postType=movies|tvshows|animes
 *        -> { data: { posts: [ { _id, title, slug, type, release_date } ] } }
 *   /wp-api/v1/single/<tipo>?slug=&postType=
 *        -> { data: { _id, … } }                     (ficha: id sin buscar)
 *   /wp-api/v1/single/episodes/list?_id=&season=&page=1&postsPerPage=60
 *        -> { data: { posts: [ { _id, season_number, episode_number } ] } }
 *   /wp-api/v1/player?postId=&demo=0
 *        -> { data: { embeds: [ { url, server, lang, quality } ] } }
 *
 * Los embeds son `vimeos.net/embed-….html` y `videoapp.zip/e/…` (a veces VOE,
 * StreamWish, Doodstream): todos tienen resolver propio en lib/resolvers.js.
 */
var core = require("./core.js");
var resolvers = require("./resolvers.js");
var players = require("./players.js");
var subs = require("./subs.js");

/** Tipos de post que hay que probar para cada mediaType. */
var TYPES = { movie: ["movies"], series: ["tvshows", "animes"] };

/* ------------------------------------------------------------------ utilidades */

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

/** "Alta Fidelidad" + 2000 -> "alta-fidelidad-2000" (slug del sitio). */
function slugify(title, year) {
  var slug = core.normalize(title).replace(/\s+/g, "-");
  if (!slug) return "";
  return year ? slug + "-" + year : slug;
}

/* ------------------------------------------------------------------ búsqueda */

function searchApi(cfg, query, postType, page) {
  var url =
    cfg.api +
    "/search?q=" +
    encodeURIComponent(query) +
    "&page=" +
    (page || 1) +
    (postType ? "&postType=" + encodeURIComponent(postType) : "");
  return core.requestJson(url, { headers: cfg.headers, timeout: 13000, retries: 0 }).then(function (json) {
    var posts = (json && json.data && json.data.posts) || [];
    var out = [];
    for (var i = 0; i < posts.length; i++) {
      var post = posts[i] || {};
      if (!post._id || !post.slug) continue;
      // Las fichas de episodios salen en la búsqueda como `type: "episodes"`:
      // sin filtrarlas, "breaking bad" devolvía "Temporada 5 Episodio 16".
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

function bySlug(cfg, postType, slug) {
  var url = cfg.api + "/single/" + postType + "?slug=" + encodeURIComponent(slug) + "&postType=" + postType;
  return core
    .requestJson(url, { headers: cfg.headers, timeout: 11000, retries: 0 })
    .then(function (json) {
      return postFrom(json && json.data, postType);
    })
    .catch(function () {
      return null;
    });
}

/**
 * Ficha del título. Primero prueba el slug directo (título es + año, luego el
 * original): ahorra la búsqueda y no depende de que el buscador acierte.
 * Tope global de 9 s: sin él, 2 tipos × 3 slugs + 4 búsquedas de 11 s pasaban
 * del minuto y Nuvio cortaba el provider antes de devolver nada.
 */
function findPost(cfg, tmdb, isMovie) {
  var titles = core.searchTitles(tmdb);
  var types = isMovie ? TYPES.movie : TYPES.series;
  var budget = core.deadline(9000);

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
            return budget.guard(bySlug(cfg, postType, slug), null);
          });
        })(slugs[i]);
      }
    })(types[t]);
  }

  return chain.then(function (post) {
    if (post) return post;
    var found = null;
    var searchChain = Promise.resolve();
    for (var i = 0; i < titles.length && i < 4; i++) {
      (function (query, postType) {
        searchChain = searchChain.then(function () {
          if (found || budget.expired()) return null;
          return budget.guard(searchApi(cfg, query, postType, 1), []).then(function (posts) {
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

/**
 * Ids del episodio. Algunos sitios duplican el mismo capítulo (Gnula lista
 * «Temporada 1 Episodio 1» dos veces) y sólo una copia tiene servidores, así
 * que se devuelven todas las coincidencias y se prueban en orden.
 */
function episodeIds(cfg, seriesId, season, episode) {
  var url =
    cfg.api +
    "/single/episodes/list?_id=" +
    encodeURIComponent(seriesId) +
    "&season=" +
    encodeURIComponent(season) +
    "&page=1&postsPerPage=60";
  return core.requestJson(url, { headers: cfg.headers, timeout: 13000, retries: 0 }).then(function (json) {
    var posts = (json && json.data && json.data.posts) || [];
    var out = [];
    for (var i = 0; i < posts.length; i++) {
      var post = posts[i] || {};
      if (!post._id) continue;
      if (Number(post.season_number) === Number(season) && Number(post.episode_number) === Number(episode)) {
        var id = String(post._id);
        if (out.indexOf(id) === -1 && out.length < 3) out.push(id);
      }
    }
    return out;
  }).catch(function () {
    return [];
  });
}

/* -------------------------------------------------------------- reproductores */

function pickEmbeds(cfg, postId) {
  var url = cfg.api + "/player?postId=" + encodeURIComponent(postId) + "&demo=0";
  return core.requestJson(url, { headers: cfg.headers, timeout: 13000, retries: 0 }).then(function (json) {
    var list = (json && json.data && json.data.embeds) || [];
    var out = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var embed = list[i] || {};
      var target = embed.url || embed.link || "";
      if (!target || /^magnet:/i.test(target)) continue;
      // El «reproductor» interno del propio sitio (BASE/embed.html?…) sólo
      // devuelve otra página HTML: lo excluye igual la implementación de
      // referencia de estos sitios.
      var absolute = core.absoluteUrl(cfg.base, target);
      if (!absolute || absolute.indexOf(cfg.base + "/embed.html") === 0) continue;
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

function resolveEmbeds(cfg, embeds) {
  return Promise.all(
    embeds.map(function (item) {
      if (/\.(m3u8|mp4)(\?|$)/i.test(item.url)) {
        return Promise.resolve({
          url: item.url,
          quality: item.quality || core.qualityFromUrl(item.url),
          lang: item.lang,
          server: item.server || "Directo",
          headers: { "User-Agent": core.UA, Referer: cfg.base + "/" },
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

/**
 * cfg: { base, api, headers, label, providerId }
 * Devuelve siempre un array; nunca lanza.
 */
function getStreams(cfg, tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  var t = isMovie ? null : parseInt(season, 10) || 1;
  var e = isMovie ? null : parseInt(episode, 10) || 1;
  core.log("[" + cfg.label + "] petición", mediaType, tmdbId, season, episode);

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return findPost(cfg, tmdb, isMovie).then(function (post) {
        if (!post || !post.id) {
          core.log("[" + cfg.label + "] sin coincidencia");
          return [];
        }
        core.log("[" + cfg.label + "] ficha", post.title || post.slug);
        if (isMovie) {
          return pickEmbeds(cfg, post.id).then(function (embeds) {
            return resolveEmbeds(cfg, embeds);
          });
        }
        return episodeIds(cfg, post.id, t, e).then(function (ids) {
          if (!ids.length) {
            core.log("[" + cfg.label + "] sin episodio", t, e);
            return [];
          }
          // Varias copias del mismo capítulo: se queda la primera que tenga
          // servidores (los sitios dejan episodios vacíos duplicados).
          var index = 0;
          function attempt() {
            if (index >= ids.length) return Promise.resolve([]);
            var id = ids[index++];
            return pickEmbeds(cfg, id).then(function (embeds) {
              if (!embeds.length) return attempt();
              return resolveEmbeds(cfg, embeds);
            });
          }
          return attempt();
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
            cfg.name + " · " + server,
            quality + " · " + lang + " · " + server + (isMovie ? "" : " · T" + t + "E" + e),
            item.url,
            quality,
            item.headers || { "User-Agent": core.UA, Referer: cfg.base + "/" },
            cfg.providerId
          )
        );
      }
      var unique = core.dedupe(streams);
      core.log("[" + cfg.label + "] streams", unique.length);
      return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, { tmdbId: tmdbId, season: t, episode: e }, 6000);
    })
    .catch(function (err) {
      core.log("[" + cfg.label + "] error", err && err.message);
      return [];
    });
}

/** Diagnóstico para dev/live.js: ¿la API responde y trae la ficha? */
function searchProbe(cfg, tmdb) {
  var query = (core.searchTitles(tmdb) || [])[0] || "";
  if (!query) return Promise.resolve("sin título que buscar");
  return searchApi(cfg, query, "movies", 1).then(function (posts) {
    return posts.length ? "API OK, " + posts.length + " resultados para '" + query + "'" : "API OK, 0 resultados";
  }).catch(function (e) {
    return "error: " + e.message;
  });
}

module.exports = {
  getStreams: getStreams,
  searchProbe: searchProbe,
  searchApi: searchApi,
  pickPost: pickPost,
  pickEmbeds: pickEmbeds,
  episodeIds: episodeIds,
  slugify: slugify,
  langCode: langCode,
  qualityFromText: qualityFromText,
};
