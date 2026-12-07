/**
 * sololatino.js — plugin de Nuvio para https://sololatino.net
 *
 * Cadena:
 *   TMDB -> títulos es-MX -> /buscar?q= -> tarjeta (/pelicula|/serie/<slug>)
 *   serie:   ficha -> panel data-season-panel="<n>" -> a.ep-item (o por número)
 *   ficha:   data-server-url (directo) o button.server-btn (sin "premium")
 *            -> POST /api/player-url { t } + X-CSRF-TOKEN / Cookie -> { url }
 *   respaldo: Embed69 (https://embed69.org/video/<imdb>[-T x EE]) cifrado AES.
 *   Cada embed pasa por lib/resolvers.js (VOE, StreamWish, VidHide, Vimeus…).
 *
 * Subtítulos: los que el sitio publica en su reproductor (*.vtt junto al
 * player) más el catálogo en español de lib/subs.js.
 */
var core = require("../lib/core.js");
var resolvers = require("../lib/resolvers.js");
var players = require("../lib/players.js");
var subs = require("../lib/subs.js");

var BASE = "https://sololatino.net";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
};

/* ------------------------------------------------------------------- búsqueda */

var FILLER = ["ver", "online", "gratis", "latino", "castellano", "subtitulado", "espanol", "hd", "full", "completa", "pelicula", "serie"];

function cleanForMatch(value) {
  var words = core.normalize(value).split(" ").filter(Boolean);
  var out = [];
  for (var i = 0; i < words.length; i++) {
    if (FILLER.indexOf(words[i]) === -1) out.push(words[i]);
  }
  return out.join(" ") || core.normalize(value);
}

/** Parecido 0..1 entre el título del sitio y el de TMDB. */
function similarity(a, b) {
  var x = cleanForMatch(a);
  var y = cleanForMatch(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  var short = x.length <= y.length ? x : y;
  var long = x.length <= y.length ? y : x;
  var contains = (" " + long + " ").indexOf(" " + short + " ") >= 0 ? 0.6 + (0.4 * short.length) / long.length : 0;
  var px = x.split(" ");
  var py = y.split(" ");
  var common = 0;
  for (var i = 0; i < px.length; i++) {
    if (py.indexOf(px[i]) !== -1) common += 1;
  }
  var words = px.length && py.length ? common / Math.max(px.length, py.length) : 0;
  return Math.max(contains, words);
}

/** Tarjetas de /buscar: <div class="... card ..."> con .card__title y href. */
function parseSearch(html, isMovie) {
  var text = String(html || "");
  var out = [];
  var seen = {};
  var chunks = text.split(/<div[^>]*class="[^"]*\bcard\b/i);
  for (var i = 1; i < chunks.length; i++) {
    var block = chunks[i];
    var href = block.match(/<a[^>]+href="([^"]+)"/);
    if (!href) continue;
    var url = core.decodeEntities(href[1]);
    if (url.charAt(0) === "/") url = BASE + url;
    var path = url.split("#")[0].split("?")[0];
    var isMovieHref = /\/pelicula\//i.test(path);
    var isSerieHref = /\/serie\//i.test(path);
    if (!isMovieHref && !isSerieHref) continue;
    if (isMovie && !isMovieHref) continue;
    if (!isMovie && !isSerieHref) continue;
    var slug = path.replace(/\/+$/, "").split("/").pop();
    if (!slug || seen[slug]) continue;
    seen[slug] = true;
    var titleHtml = (block.match(/class="[^"]*card__title[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || [])[1];
    var title = core.cleanTitle(core.stripTags(titleHtml || ""));
    var year = 0;
    var yearMatch = block.match(/\b(19|20)\d{2}\b/);
    if (yearMatch) year = parseInt(yearMatch[0], 10);
    if (title) out.push({ title: title, kind: isMovieHref ? "movie" : "series", slug: slug, path: path, url: url, year: year, index: i });
  }
  return out;
}

function findEntry(tmdb, isMovie) {
  var titles = core.searchTitles(tmdb);
  var index = 0;

  function byScore(list) {
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < list.length; i++) {
      var score = similarity(list[i].title, (tmdb.titles || []).join(" "));
      for (var t = 0; t < (tmdb.titles || []).length; t++) {
        score = Math.max(score, similarity(list[i].title, tmdb.titles[t]));
      }
      if (tmdb.year && list[i].year) {
        var diff = Math.abs(tmdb.year - list[i].year);
        if (diff === 0) score += 0.3;
        else if (diff > 2) score -= 0.3;
      }
      score -= i * 0.01;
      if (score > bestScore) {
        bestScore = score;
        best = list[i];
      }
    }
    return bestScore >= 0.8 ? best : null;
  }

  var budget = core.deadline(9000);
  function step() {
    if (index >= titles.length || budget.expired()) return Promise.resolve(null);
    var query = titles[index++];
    return budget
      .guard(core.request(BASE + "/buscar?q=" + encodeURIComponent(query), { headers: HEADERS, timeout: 15000 }), { ok: false })
      .then(function (res) {
        var found = res && res.ok ? byScore(parseSearch(res.text, isMovie)) : null;
        return found || step();
      })
      .catch(function () {
        return step();
      });
  }

  return step();
}

/* ------------------------------------------------------------------ episodios */

/** Busca el enlace del episodio en el panel de temporada de la ficha. */
function episodeHref(html, season, episode) {
  var text = String(html || "");
  var panels = text.split(/(?=<div[^>]*data-season-panel=)/i).filter(function (chunk) {
    return /^<div[^>]*data-season-panel=/i.test(chunk);
  });
  for (var p = 0; p < panels.length; p++) {
    var number = parseInt((panels[p].match(/data-season-panel="(\d+)"/) || [])[1], 10);
    if (number !== season) continue;
    var re = /<a[^>]+(?:class="[^"]*ep-item[^"]*"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*class="[^"]*ep-item[^"]*")[^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    var links = [];
    var fallback = null;
    while ((m = re.exec(panels[p])) !== null) {
      var href = core.decodeEntities(m[1] || m[2] || "");
      var body = m[3] || "";
      var numText = (body.match(/class="[^"]*ep-num[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || [])[1];
      var num = parseInt(core.stripTags(numText || "").replace(/^e/i, ""), 10);
      links.push(href);
      if (num === episode) fallback = href;
    }
    if (fallback) return fallback;
    if (links[episode - 1]) return links[episode - 1];
  }
  return null;
}

/* -------------------------------------------------------------- reproductores */

function cookiesOf(res) {
  if (!res || !res.headers) return "";
  var raw = "";
  try {
    raw = res.headers.get("set-cookie") || "";
  } catch (e) {
    raw = "";
  }
  var parts = String(raw).split(/,(?=[^;]+=)/);
  var pairs = [];
  for (var i = 0; i < parts.length; i++) {
    var pair = parts[i].split(";")[0].trim();
    if (pair.indexOf("=") > 0) pairs.push(pair);
  }
  return pairs.join("; ");
}

/** La URL del CDN no siempre dice la resolución; "Auto" no aporta nada. */
function qualityOf(url) {
  var q = core.qualityFromUrl(url);
  return q === "Auto" ? "1080p" : q;
}

function matchLang(label) {
  var text = core.normalize(label);
  if (/latino|\blat\b|latam|mexic/.test(text)) return "LAT";
  if (/castellano|castelano|espana/.test(text)) return "ESP";
  if (/subtitulad|\bvose\b|\bsub\b/.test(text)) return "SUB";
  if (/ingles|english/.test(text)) return "ENG";
  return "";
}

/**
 * Los botones "server-btn" llevan un token; el nombre real del servidor sale de
 * POST /api/player-url. Devuelve también el HTML de la ficha: de ahí salen los
 * .vtt que publique el player (así no se pide la página dos veces).
 */
function siteServers(pageUrl) {
  return core.request(pageUrl, { headers: core.merge(HEADERS, { Referer: BASE + "/" }), timeout: 16000 }).then(function (res) {
    if (!res.ok || !res.text) return { servers: [], html: "" };
    var html = res.text;
    var cookie = cookiesOf(res);
    var csrf = (html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/i) || [])[1] || "";

    var direct = [];
    var mediaRe = /data-server-url="([^"]+)"/g;
    var m;
    while ((m = mediaRe.exec(html)) !== null) {
      var url = core.absoluteUrl(pageUrl, core.decodeEntities(m[1]));
      if (url && direct.indexOf(url) === -1) direct.push(url);
    }
    if (direct.length) {
      return {
        html: html,
        servers: direct.map(function (target) {
          return { url: target, lang: "", direct: true, referer: pageUrl };
        }),
      };
    }

    var buttons = [];
    var btnRe = /<button[^>]*class="[^"]*server-btn[^"]*"[^>]*>([\s\S]*?)<\/button>/gi;
    while ((m = btnRe.exec(html)) !== null) {
      var label = core.stripTags(m[1] || "");
      if (/premium/i.test(label)) continue;
      var token = (m[0].match(/data-player-token="([^"]+)"/) || [])[1];
      if (!token) continue;
      var langAttr = (m[0].match(/data-(?:lang|language|idioma)="([^"]+)"/) || [])[1] || "";
      buttons.push({ token: token, lang: matchLang(langAttr + " " + label) });
    }
    if (!buttons.length) return { servers: [], html: html };
    if (buttons.length > 6) buttons = buttons.slice(0, 6);

    return Promise.all(
      buttons.map(function (btn) {
        var headers = core.merge(HEADERS, {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-CSRF-TOKEN": csrf,
          "X-Requested-With": "XMLHttpRequest",
          Referer: pageUrl,
        });
        if (cookie) headers.Cookie = cookie;
        return core
          .requestJson(BASE + "/api/player-url", {
            method: "POST",
            headers: headers,
            body: JSON.stringify({ t: btn.token }),
            timeout: 12000,
            retries: 0,
          })
          .then(function (json) {
            if (!json || !json.url) return null;
            return { url: core.absoluteUrl(pageUrl, json.url), lang: btn.lang, referer: pageUrl };
          })
          .catch(function () {
            return null;
          });
      })
    ).then(function (list) {
      return { servers: list.filter(Boolean), html: html };
    });
  });
}

/**
 * Respaldo: el catálogo de Embed69 indexado por IMDb.
 *
 * La ruta vigente es `/video/<imdb>[-<T>x<EE>]` (la que usa también el provider
 * de referencia para este mismo sitio). `/f/<imdb>` es la antigua y ya no
 * publica los `dataLink`, así que se prueba la nueva primero y la vieja después
 * solo por si el sitio vuelve atrás.
 */
function embed69Urls(tmdb, isMovie, season, episode) {
  var imdb = (tmdb && tmdb.imdb) || "";
  if (!imdb) return [];
  var ep = episode < 10 ? "0" + episode : String(episode);
  var video = isMovie ? "/video/" + imdb : "/video/" + imdb + "-" + season + "x" + ep;
  var legacy = isMovie ? "/f/" + imdb : "/f/" + imdb + "-" + season + "x" + ep;
  return ["https://embed69.org" + video, "https://embed69.org" + legacy];
}

function resolveTarget(target) {
  var item = target || {};
  if (/\.(m3u8|mp4)(\?|$)/i.test(item.url)) {
    return Promise.resolve({
      url: item.url,
      quality: core.qualityFromUrl(item.url),
      lang: item.lang,
      server: "Directo",
      headers: { "User-Agent": core.UA, Referer: item.referer || BASE + "/" },
    });
  }
  return resolvers.resolveOne(item.url).then(function (result) {
    if (!result) return null;
    result.lang = item.lang;
    return result;
  });
}

function resolveTargets(targets) {
  var embeds = [];
  var seen = {};
  for (var i = 0; i < targets.length; i++) {
    var item = targets[i];
    if (!item || !item.url) continue;
    if (seen[item.url]) continue;
    seen[item.url] = true;
    embeds.push(resolveTarget(item));
  }
  return Promise.all(embeds).then(function (list) {
    return list.filter(Boolean);
  });
}

/* --------------------------------------------------------------- subtítulos */

/** Los player del sitio suelen publicar pistas .vtt; se recogen si están. */
function siteSubs(html, pageUrl) {
  var text = String(html || "");
  var out = [];
  var re = /["']([^"']+\.(?:vtt|srt)(?:\?[^"']*)?)["']/gi;
  var m;
  while ((m = re.exec(text)) !== null) {
    var url = core.absoluteUrl(pageUrl, core.decodeEntities(m[1]));
    if (!url) continue;
    var dup = false;
    for (var i = 0; i < out.length; i++) if (out[i].url === url) dup = true;
    if (dup) continue;
    out.push({ url: url, lang: "spa", label: "Español · SoloLatino" });
    if (out.length >= 4) break;
  }
  return out;
}

function withSubs(streams, html, pageUrl, type, id, context) {
  if (!streams.length) return Promise.resolve(streams);
  var site = siteSubs(html, pageUrl || BASE + "/");
  return Promise.all([Promise.resolve(site), core.withTimeout(subs.fetchSubtitles(type, id, context), 6000, []).catch(function () { return []; })])
    .then(function (pair) {
      var list = (pair[0] || []).concat(pair[1] || []);
      var seen = {};
      var merged = [];
      for (var i = 0; i < list.length; i++) {
        if (!list[i] || !list[i].url || seen[list[i].url]) continue;
        seen[list[i].url] = true;
        merged.push(list[i]);
      }
      if (!merged.length) return streams;
      for (var s = 0; s < streams.length; s++) {
        if (!streams[s].subtitles) streams[s].subtitles = merged.slice();
      }
      return streams;
    });
}

/* ------------------------------------------------------------------ getStreams */

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  var t = isMovie ? null : parseInt(season, 10) || 1;
  var e = isMovie ? null : parseInt(episode, 10) || 1;
  core.log("[SoloLatino] petición", mediaType, tmdbId, season, episode);

  var tmdb = null;
  var entry = null;

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (info) {
      tmdb = info;
      if (!tmdb) return null;
      return findEntry(tmdb, isMovie);
    })
    .then(function (found) {
      if (!found) {
        core.log("[SoloLatino] sin coincidencia, se usa Embed69");
        return resolveTargets(embed69Urls(tmdb, isMovie, t, e).map(function (url) { return { url: url, lang: "LAT", referer: BASE + "/" }; }));
      }
      entry = found;
      var pageUrl = found.url || BASE + (found.path || (isMovie ? "/pelicula/" : "/serie/") + found.slug);
      core.log("[SoloLatino] ficha", found.title);

      var target =
        isMovie || found.kind === "movie"
          ? Promise.resolve(pageUrl)
          : core.request(pageUrl, { headers: HEADERS, timeout: 16000 }).then(function (res) {
              var href = res.ok ? episodeHref(res.text, t, e) : null;
              return href ? core.absoluteUrl(pageUrl, href) : "";
            });

      return target
        .then(function (watchUrl) {
          if (!watchUrl) return null;
          return siteServers(watchUrl).then(function (result) {
            return { watchUrl: watchUrl, servers: (result && result.servers) || [], html: (result && result.html) || "" };
          });
        })
        .then(function (ctx) {
          if (!ctx) return [];
          var fallback = embed69Urls(tmdb, isMovie, t, e).map(function (url) {
            return { url: url, lang: "LAT", referer: BASE + "/" };
          });
          var primary = (ctx.servers || []).map(function (item) {
            return { url: item.url, lang: item.lang, referer: item.referer || ctx.watchUrl };
          });
          return resolveTargets(primary).then(function (list) {
            if (list.length) return { list: list, page: ctx.watchUrl, html: ctx.html };
            core.log("[SoloLatino] el sitio no respondió, se usa Embed69");
            return resolveTargets(fallback).then(function (backup) {
              return { list: backup, page: ctx.watchUrl, html: ctx.html };
            });
          });
        });
    })
    .then(function (res) {
      var list = (res && res.list) || [];
      var page = res && res.page;
      var html = (res && res.html) || "";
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
            "SoloLatino · " + server,
            quality + " · " + lang + " · " + server + (isMovie ? "" : " · T" + t + "E" + e),
            item.url,
            quality,
            item.headers || { "User-Agent": core.UA, Referer: BASE + "/" },
            "sololatino"
          )
        );
      }
      var unique = core.dedupe(streams);
      core.log("[SoloLatino] streams", unique.length);
      return withSubs(unique, html, page, isMovie ? "movie" : "series", "tmdb:" + tmdbId, {
        tmdbId: tmdbId,
        season: t,
        episode: e,
      });
    })
    .catch(function (err) {
      core.log("[SoloLatino] error", err && err.message);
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
    var found = parseSearch(res.text, isMovie);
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
    episodeHref: episodeHref,
    similarity: similarity,
    embed69Urls: embed69Urls,
    matchLang: matchLang,
    searchProbe: searchProbe,
  },
};
