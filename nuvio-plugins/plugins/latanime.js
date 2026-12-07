/**
 * latanime.js — plugin de Nuvio para https://latanime.org
 *
 * Cadena:
 *   TMDB -> títulos es-MX -> /buscar?q= -> /anime/<slug> (los títulos llevan
 *   la versión: "Latino", "Castellano", o ninguna = subtitulado).
 *   ficha /anime/<slug> -> /ver/<slug>-episodio-<n> -> data-player="<base64>"
 *   (a veces vía https://mojon.latanime.org/aqua/fn?url=) -> embeds
 *   (filemoon, doodstream, lulu, mixdrop, voe, mp4upload, streamwish…).
 *
 * Como en el sitio casi todo es anime, además de TV acepta películas: en ese
 * caso la ficha es el OVA/película y el enlace del episodio 1.
 * Los episodios subtitulados traen su propia pista; si no, se añaden los
 * subtítulos en español de lib/subs.js.
 */
var core = require("../lib/core.js");
var cryptoLib = require("../lib/crypto.js");
var resolvers = require("../lib/resolvers.js");
var players = require("../lib/players.js");
var subs = require("../lib/subs.js");

var BASE = "https://latanime.org";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
  Referer: BASE + "/",
};

var AUDIO = ["latino", "castellano", "castelano", "subtitulado", "subtitulada", "sub", "doblado", "dubbed", "audio"];

function audioOf(text) {
  var s = core.normalize(text);
  if (/latino|latam|\blat\b/.test(s)) return "LAT";
  if (/castellano|castelano|espana/.test(s)) return "ESP";
  if (/subtitulad|\bsub\b|\bvose\b/.test(s)) return "SUB";
  return "";
}

/** Quita audio, año y marcas de temporada para comparar solo el nombre. */
function baseTitle(text) {
  var words = core.normalize(text).split(" ").filter(function (word) {
    if (!word) return false;
    if (AUDIO.indexOf(word) !== -1) return false;
    if (/^(19|20)\d{2}$/.test(word)) return false;
    return true;
  });
  var joined = words.join(" ");
  return joined
    .replace(/\b(?:temporada|season)\s*\d{1,2}\b/g, " ")
    .replace(/\b(?:parte|part)\s*\d\b/g, " ")
    .replace(/\bs\s?\d{1,2}\b/g, " ")
    .replace(/\b(?:ova|oav|movie|pelicula|especial|special)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function seasonOf(text) {
  var t = core.normalize(text);
  var part = t.match(/\b(?:parte|part)\s*(\d)\b/);
  var num =
    t.match(/\bs\s?(\d{1,2})\b/) ||
    t.match(/\b(?:temporada|season)\s*(\d{1,2})\b/) ||
    t.match(/\b(\d{1,2})\s*(?:a|ra|da)?\s*(?:temporada|season)\b/);
  var season = num ? parseInt(num[1], 10) : null;
  if (season === null) {
    var bare = t.match(/(?:^|\s)(\d{1,2})$/);
    if (bare) {
      var n = parseInt(bare[1], 10);
      if (n >= 2 && n <= 9) season = n;
    }
  }
  var final = /\bfinal\s+(season|chapters?)\b/.test(t) || /\bthe final season\b/.test(t);
  return { season: season, part: part ? parseInt(part[1], 10) : 1, final: final };
}

function scoreTitle(candidate, targets) {
  var name = baseTitle(candidate);
  if (!name) return -1;
  var words = name.split(" ");
  var best = -9999;
  for (var i = 0; i < targets.length; i++) {
    var target = core.normalize(targets[i]);
    if (!target) continue;
    var expected = target.split(" ");
    var common = 0;
    for (var w = 0; w < words.length; w++) {
      if (expected.indexOf(words[w]) !== -1) common += 1;
    }
    var score = common * 50;
    if (name === target) score += 600;
    var coverTarget = common / expected.length;
    var coverCandidate = words.length ? common / words.length : 0;
    if (common === expected.length) {
      if (expected.length <= 2) score += words.length <= expected.length ? 250 : words.length <= expected.length + 1 ? 100 : -200;
      else score += coverCandidate >= 0.6 ? 450 : coverCandidate >= 0.4 ? 220 : 60;
    } else if (coverTarget >= 0.75 && coverCandidate >= 0.5) {
      score += 140;
    }
    var extra = words.length - common;
    if (extra > 0) score -= extra * 40;
    if (words.length === 1 && expected.length === 1 && words[0] !== expected[0]) score -= 200;
    if (score > best) best = score;
  }
  return best;
}

/* ------------------------------------------------------------------- búsqueda */

/** Cada tarjeta de /buscar abre con `<div ... class="col-6 my-3 ...">`. */
function parseSearch(html) {
  var chunks = String(html || "").split("col-6 my-3");
  var out = [];
  var seen = {};
  for (var i = 1; i < chunks.length; i++) {
    var block = chunks[i];
    var href = block.match(/<a[^>]+href="([^"]*\/anime\/[^"]*)"/);
    var heading = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
    if (!href || !heading) continue;
    var url = core.decodeEntities(href[1]);
    if (url.charAt(0) === "/") url = BASE + url;
    var slug = url.replace(/\/+$/, "").split("/").pop();
    if (!slug || seen[slug]) continue;
    seen[slug] = true;
    var title = core.stripTags(heading[1]).replace(/\s+/g, " ").trim();
    if (!title) continue;
    out.push({ title: title, slug: slug, url: url, audio: audioOf(title) || audioOf(slug), index: i });
  }
  return out;
}

function isEpisodeEntry(title, targetSeason, isMovie) {
  var t = core.normalize(title);
  if (!isMovie && /\b(ova|oav|movie|pelicula|especial|special)\b/.test(t)) return false;
  var info = seasonOf(title);
  if (info.part > 1) return false;
  if (info.season === null) return targetSeason === 1;
  return info.season === targetSeason;
}

function findAnime(tmdb, isMovie, targetSeason) {
  var targets = core.searchTitles(tmdb).slice(0, 4);
  var best = null;
  var bestScore = -9999;
  var index = 0;

  var budget = core.deadline(9000);
  function step() {
    if (index >= targets.length || budget.expired()) {
      var minimum = isMovie ? 280 : 650;
      core.log("[LatAnime] mejor", best && best.title, bestScore);
      return Promise.resolve(best && bestScore >= minimum ? best : null);
    }
    var query = targets[index++];
    return budget
      .guard(core.request(BASE + "/buscar?q=" + encodeURIComponent(query), { headers: HEADERS, timeout: 15000 }), { ok: false })
      .then(function (res) {
        var list = res && res.ok ? parseSearch(res.text) : [];
        for (var i = 0; i < list.length; i++) {
          if (!isEpisodeEntry(list[i].title, targetSeason, isMovie)) continue;
          var score = scoreTitle(list[i].title, targets);
          var rank = list[i].audio === "LAT" ? 0 : list[i].audio === "ESP" ? 1 : 2;
          var bestRank = best ? (best.audio === "LAT" ? 0 : best.audio === "ESP" ? 1 : 2) : 9;
          if (score > bestScore || (score === bestScore && rank < bestRank)) {
            bestScore = score;
            best = list[i];
          }
        }
        return step();
      })
      .catch(function () {
        return step();
      });
  }

  return step();
}

/* ------------------------------------------------------------------ episodios */

function parseEpisodes(html) {
  var out = [];
  var re = /href="([^"]*\/ver\/[^"]*)"/g;
  var m;
  while ((m = re.exec(String(html || ""))) !== null) {
    var url = core.decodeEntities(m[1]);
    if (url.charAt(0) === "/") url = BASE + url;
    var num = url.match(/-episodio-(\d+)\/?$/);
    if (!num) continue;
    if (out.some(function (ep) { return ep.url === url; })) continue;
    out.push({ url: url, num: parseInt(num[1], 10) });
  }
  return out;
}

/** data-player="<base64 de la URL del reproductor>" (base64 propio: sin atob). */
function parsePlayers(html) {
  var out = [];
  var re = /data-player="([^"]+)"/g;
  var m;
  while ((m = re.exec(String(html || ""))) !== null) {
    var raw = m[1];
    var decoded = cryptoLib.b64ToUtf8(raw);
    if (!decoded) continue;
    decoded = decoded
      .replace("https://monoschinos2.com/reproductor?url=", "")
      .replace("https://mojon.latanime.org/aqua/fn?url=", "");
    try {
      decoded = decodeURIComponent(decoded);
    } catch (e2) {}
    if (decoded.indexOf("http") !== 0) continue;
    if (out.indexOf(decoded) === -1) out.push(decoded);
  }
  return out;
}

/* -------------------------------------------------------------- reproductores */

/** Los player de anime casi nunca ponen resolución en la URL. */
function qualityOf(url) {
  var q = core.qualityFromUrl(url);
  return q === "Auto" ? "720p" : q;
}

function embedKind(url) {
  var low = String(url || "").toLowerCase();
  if (/\.(m3u8|mp4)(\?|$)/.test(low)) return "Directo";
  if (low.indexOf("filemoon") !== -1) return "Filemoon";
  if (low.indexOf("dood") !== -1 || low.indexOf("dsvplay") !== -1 || low.indexOf("d0000d") !== -1) return "Doodstream";
  if (low.indexOf("lulu") !== -1) return "LuluStream";
  if (low.indexOf("mixdrop") !== -1) return "MixDrop";
  if (low.indexOf("voe") !== -1) return "VOE";
  if (low.indexOf("mp4upload") !== -1) return "MP4Upload";
  if (low.indexOf("yourupload") !== -1) return "YourUpload";
  if (/streamwish|hlswish|strwish|vibuxer|hglink/.test(low)) return "StreamWish";
  if (/vidhide|dintezuvio|filelions/.test(low)) return "VidHide";
  return resolvers.serverLabel(url) || "Online";
}

function resolvePlayers(playersList, lang, referer) {
  return Promise.all(
    playersList.slice(0, 6).map(function (url) {
      if (/\.(m3u8|mp4)(\?|$)/i.test(url)) {
        return Promise.resolve({
          url: url,
          quality: core.qualityFromUrl(url),
          lang: lang,
          server: "Directo",
          headers: { "User-Agent": core.UA, Referer: referer },
        });
      }
      return resolvers.resolveOne(url).then(function (result) {
        if (!result || !result.url) return null;
        result.lang = lang;
        if (!result.server) result.server = embedKind(url);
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
  var t = isMovie ? 1 : parseInt(season, 10) || 1;
  var e = isMovie ? 1 : parseInt(episode, 10) || 1;
  core.log("[LatAnime] petición", mediaType, tmdbId, season, episode);

  var anime = null;

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return findAnime(tmdb, isMovie, t).then(function (found) {
        anime = found;
        if (!found) {
          core.log("[LatAnime] sin coincidencia");
          return [];
        }
        core.log("[LatAnime] anime", found.title);
        return core.request(found.url, { headers: HEADERS, timeout: 15000 }).then(function (res) {
          var episodes = res.ok ? parseEpisodes(res.text) : [];
          var target = null;
          for (var i = 0; i < episodes.length; i++) {
            if (episodes[i].num === e) {
              target = episodes[i].url;
              break;
            }
          }
          if (!target && isMovie && episodes.length) target = episodes[0].url;
          if (!target) {
            core.log("[LatAnime] episodio no encontrado");
            return [];
          }
          return core.request(target, { headers: HEADERS, timeout: 15000 }).then(function (ep) {
            var list = ep.ok ? parsePlayers(ep.text) : [];
            if (!list.length) {
              core.log("[LatAnime] sin reproductores");
              return [];
            }
            return resolvePlayers(list, found.audio || "LAT", target);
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
        var quality = item.quality || qualityOf(item.url);
        var server = item.server || embedKind(item.url);
        var lang = players.langLabel(item.lang);
        streams.push(
          core.makeStream(
            "LatAnime · " + server,
            quality + " · " + lang + " · " + server + (isMovie ? "" : " · T" + t + "E" + e),
            item.url,
            quality,
            item.headers || { "User-Agent": core.UA, Referer: anime ? anime.url : BASE + "/" },
            "latanime"
          )
        );
      }
      var unique = core.dedupe(streams);
      core.log("[LatAnime] streams", unique.length);
      return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, { tmdbId: tmdbId, season: t, episode: e }, 6000);
    })
    .catch(function (err) {
      core.log("[LatAnime] error", err && err.message);
      return [];
    });
}

/**
 * Diagnóstico para dev/live.js: hace UNA búsqueda real y dice qué pasó.
 * No se usa en producción; sirve para distinguir "el sitio no tiene el título"
 * de "el sitio nos bloqueó" o "cambió el HTML de las tarjetas".
 */
function searchProbe(tmdb, isMovie) {
  var query = (core.searchTitles(tmdb) || [])[0] || "";
  if (!query) return Promise.resolve("sin título que buscar");
  var url = BASE + "/buscar?q=" + encodeURIComponent(query);
  return core.request(url, { headers: HEADERS, timeout: 15000, retries: 0 }).then(function (res) {
    if (!res) return "sin respuesta";
    if (!res.ok) return "HTTP " + res.status + " (bloqueado o caído)";
    var found = parseSearch(res.text);
    var hasCards = /card/i.test(res.text);
    return "HTTP 200, " + found.length + " tarjetas, 'card' en HTML: " + hasCards;
  }).catch(function (e) {
    return "error: " + e.message;
  });
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    parseSearch: parseSearch,
    parseEpisodes: parseEpisodes,
    parsePlayers: parsePlayers,
    baseTitle: baseTitle,
    seasonOf: seasonOf,
    scoreTitle: scoreTitle,
    isEpisodeEntry: isEpisodeEntry,
    searchProbe: searchProbe,
  },
};
