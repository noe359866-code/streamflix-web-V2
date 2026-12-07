/**
 * zonaleros.js — plugin de Nuvio para https://www.zona-leros.com
 *
 * ZonaLeRoS es un sitio de DESCARGAS: sus fichas no tienen reproductor propio,
 * publican tablas de enlaces (MEGA, 1fichier, OneDrive, MediaFire) y torrents.
 * Lo que sí es online son los reproductores que el sitio incrusta en las fichas
 * de película (calidades vía `POST /api/calidades`) y en cada episodio
 * (`#option0..3` + `<iframe>`).
 *
 * Cadena:
 *   TMDB -> títulos es-MX -> /search?q= -> `.ListAnimes .Anime` (peliculas/series)
 *   serie:   ficha -> `#temp-<n>` -> `a` con `<span class="Capi">nxe</span>`
 *   película: ficha -> csrf-token + `span[data-value]`
 *             -> POST /api/calidades -> `var video…["id"] = "…";` -> set `src`
 *   episodio: ficha -> `#option<n>` + `<iframe src>` (vimeos, waaw…)
 *   cada embed pasa por lib/resolvers.js; si no hay player se ofrecen los
 *   torrents (.torrent) y los enlaces MEGA/1fichier que la ficha publica.
 *
 * Subtítulos: los .vtt que publique el player + catálogo de lib/subs.js.
 */
var core = require("../lib/core.js");
var cryptoLib = require("../lib/crypto.js");
var resolvers = require("../lib/resolvers.js");
var players = require("../lib/players.js");
var subs = require("../lib/subs.js");

var BASE = "https://www.zona-leros.com";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
};

var FILLER = ["ver", "online", "gratis", "latino", "castellano", "subtitulado", "espanol", "hd", "full", "completa", "descargar", "pelicula", "serie"];

function cleanForMatch(value) {
  var words = core.normalize(value).split(" ").filter(Boolean);
  var out = [];
  for (var i = 0; i < words.length; i++) {
    if (FILLER.indexOf(words[i]) === -1) out.push(words[i]);
  }
  return out.join(" ") || core.normalize(value);
}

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

/* ------------------------------------------------------------------- búsqueda */

/**
 * El buscador devuelve bloques "<h1>Resultados de: … en Peliculas</h1>" y
 * "<h1>… en Series TV</h1>", cada uno con su lista `.ListAnimes .Anime`.
 * Se corta el HTML en esos bloques para no mezclar películas con series.
 */
function parseSearch(html, isMovie) {
  var text = String(html || "");
  var kind = isMovie ? "movie" : "series";
  var target = isMovie ? /en\s+Peliculas/i : /en\s+Series/i;
  var chunks = text.split(/<h1[^>]*>/i);
  var out = [];
  var seen = {};
  for (var c = 0; c < chunks.length; c++) {
    var heading = chunks[c].slice(0, 200).replace(/<[^>]+>/g, " ");
    if (!target.test(heading)) continue;
    var block = chunks[c];
    var re = /<li[^>]*>([\s\S]{0,1600}?)<\/li>/gi;
    var m;
    while ((m = re.exec(block)) !== null) {
      var item = m[1];
      var href = (item.match(/href="([^"]*(?:\/peliculas\/|\/series\/)[^"]*)"/i) || [])[1];
      if (!href) continue;
      var url = core.absoluteUrl(BASE + "/", core.decodeEntities(href)).split("#")[0].split("?")[0];
      if (!new RegExp("\\/" + (isMovie ? "peliculas" : "series") + "\\/", "i").test(url)) continue;
      if (/\/(?:genero|actor|episode|year)\//i.test(url)) continue;
      var slug = url.replace(/\/+$/, "").split("/").pop();
      if (!slug || seen[slug]) continue;
      seen[slug] = true;
      var title = (item.match(/<strong>([\s\S]{0,160}?)<\/strong>/i) || [])[1] || "";
      title = core.cleanTitle(core.stripTags(title));
      if (!title) {
        var alt = (item.match(/alt="(?:ver|Ver)?\s*([^"]+)"/) || [])[1] || "";
        title = core.cleanTitle(core.decodeEntities(alt));
      }
      var year = 0;
      var desc = (item.match(/del\s+a(?:ño|no)\s*(\d{4})/i) || [])[1] || (item.match(/\b(19|20)\d{2}\b/) || [])[0] || "";
      if (desc) year = parseInt(desc, 10);
      if (title) out.push({ title: title, kind: kind, slug: slug, url: url, year: year, index: out.length });
    }
  }
  return out;
}

function pickEntry(list, tmdb) {
  var best = null;
  var bestScore = 0;
  for (var i = 0; i < (list || []).length; i++) {
    var score = 0;
    for (var t = 0; t < (tmdb.titles || []).length; t++) {
      score = Math.max(score, similarity(list[i].title, tmdb.titles[t]));
    }
    if (tmdb.year && list[i].year) {
      var diff = Math.abs(tmdb.year - list[i].year);
      if (diff === 0) score += 0.3;
      else if (diff > 1) score -= 0.4;
    }
    score -= i * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = list[i];
    }
  }
  return bestScore >= 0.6 ? best : null;
}

function findEntry(tmdb, isMovie) {
  var titles = core.searchTitles(tmdb);
  var index = 0;
  var budget = core.deadline(9000);
  function step() {
    if (index >= titles.length || budget.expired()) return Promise.resolve(null);
    var query = titles[index++];
    return budget
      .guard(core.request(BASE + "/search?q=" + encodeURIComponent(query), { headers: HEADERS, timeout: 15000 }), { ok: false })
      .then(function (res) {
        var found = res && res.ok ? pickEntry(parseSearch(res.text, isMovie), tmdb) : null;
        return found || step();
      })
      .catch(function () {
        return step();
      });
  }
  return step();
}

/* ------------------------------------------------------------------ episodios */

/** `#temp-<n>` -> `<li><a href=…><span class="Capi">nxe</span>`. */
function episodeHref(html, season, episode) {
  var text = String(html || "");
  var re = /<div[^>]*id="temp-(\d+)"([\s\S]*?)(?=<div[^>]*id="temp-\d+"|$)/gi;
  var m;
  while ((m = re.exec(text)) !== null) {
    if (parseInt(m[1], 10) !== Number(season)) continue;
    var anchors = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]{0,500}?)<\/a>/gi;
    var a;
    var list = [];
    var wanted = null;
    while ((a = anchors.exec(m[2])) !== null) {
      list.push(a[1]);
      var capi = a[2].match(/class=["']Capi["'][^>]*>\s*(?:(\d+)\s*x\s*)?(\d+)/i);
      if (!capi) continue;
      var capiSeason = capi[1] ? parseInt(capi[1], 10) : null;
      if (parseInt(capi[2], 10) === Number(episode) && (!capiSeason || capiSeason === Number(season))) wanted = a[1];
    }
    if (wanted) return absolute(wanted);
    if (list[episode - 1]) return absolute(list[episode - 1]);
  }
  return null;
}

function absolute(href) {
  return core.absoluteUrl(BASE + "/", core.decodeEntities(href)).split("#")[0];
}

/* --------------------------------------------------------------- calidades api */

/**
 * Desofusca el valor que la ficha deja en `var video["<id>"] = "<valor>"`:
 *   · ROT13 + Base64 -> URL de un redirector (`?hs=` -> zpaste/MEGA…)
 *   · URL directa http(s)
 *   · Base64 -> URL
 */
function deobfuscate(value) {
  var raw = String(value || "").replace(/^['"]|['"]$/g, "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  var rot = raw.replace(/[a-zA-Z]/g, function (ch) {
    var code = ch.charCodeAt(0);
    var base = code >= 65 && code <= 90 ? 65 : 97;
    return String.fromCharCode(((code - base + 13) % 26) + base);
  });
  var decoded = b64(rot);
  if (/^https?:\/\//i.test(decoded)) return decoded;
  var plain = b64(raw);
  if (/^https?:\/\//i.test(plain)) return plain;
  try {
    decoded = decodeURIComponent(decoded);
    if (/^https?:\/\//i.test(decoded)) return decoded;
  } catch (e) {}
  return "";
}

/**
 * Base64 -> texto. Se usa el decodificador de lib/crypto.js: QuickJS (Nuvio)
 * no expone ni `atob` ni `Buffer`.
 */
function b64(value) {
  try {
    return cryptoLib.b64ToUtf8(String(value));
  } catch (e) {
    return "";
  }
}

/** `span[data-value]` (calidad) + csrf-token de la ficha de película. */
function qualityIds(html) {
  var out = [];
  var re = /<span[^>]*id="value-(\d+)"[^>]*data-value="(\d+)"/gi;
  var m;
  while ((m = re.exec(html)) !== null) {
    out.push({ id: m[2], label: "" });
  }
  if (!out.length) {
    var alt = /data-target="#calidad-(\w+)"[^>]*>[\s\S]{0,120}?<span>([\s\S]{0,40}?)<\/span>/gi;
    while ((m = alt.exec(html)) !== null) out.push({ id: m[1], label: core.stripTags(m[2]) });
  }
  return out;
}

/** Enlaces del player dentro de la respuesta de /api/calidades. */
function parseCalidades(html) {
  var text = String(html || "");
  var out = [];
  var seen = {};
  var re = /var\s+video\s*\[\s*"([^"]+)"\s*\]\s*=\s*"([^"]+)"/gi;
  var m;
  while ((m = re.exec(text)) !== null) {
    var url = deobfuscate(m[2]);
    if (!url || seen[url]) continue;
    seen[url] = true;
    out.push(url);
  }
  if (!out.length) {
    var list = parseVideoMap(text);
    for (var i = 0; i < list.length; i++) {
      if (seen[list[i].url]) continue;
      seen[list[i].url] = true;
      out.push(list[i].url);
    }
  }
  return out;
}

/** Igual que parseCalidades pero conservando el id (para el nombre del server). */
function parseVideoMap(html) {
  var text = String(html || "");
  var out = [];
  var re = /var\s+video\s*\[\s*"([^"]+)"\s*\]\s*=\s*"([^"]+)"/gi;
  var m;
  while ((m = re.exec(text)) !== null) {
    var url = deobfuscate(m[2]);
    if (url) out.push({ id: m[1], url: url });
  }
  if (out.length) return out;
  // Algunas fichas publican un objeto `{ "id": "url" }` con comillas simples.
  var obj = /var\s+video\s*=\s*\{([\s\S]{0,4000}?)\};/i.exec(text);
  if (obj) {
    var pair = /["']([^"']+)["']\s*:\s*["']([^"']+)["']/g;
    var p;
    while ((p = pair.exec(obj[1])) !== null) {
      var value = deobfuscate(p[2]);
      if (value) out.push({ id: p[1], url: value });
    }
  }
  return out;
}

/** Los iframes que el episodio incrusta (opción 1..4). */
function episodeEmbeds(html) {
  var out = [];
  var seen = {};
  var re = /<iframe[^>]+src=["']([^"']+)["']/gi;
  var m;
  while ((m = re.exec(String(html || ""))) !== null) {
    var url = core.absoluteUrl(BASE + "/", core.decodeEntities(m[1]));
    if (!url || seen[url]) continue;
    if (/anal\.|google|youtube|doubleclick|ggpicky|instant-gaming/i.test(url)) continue;
    seen[url] = true;
    out.push(url);
  }
  return out;
}

/** Torrents y descargas directas que la ficha publica sin gate. */
function downloads(html) {
  var text = String(html || "");
  var out = [];
  var seen = {};
  var re = /href="([^"]+\.torrent[^"]*)"/gi;
  var m;
  while ((m = re.exec(text)) !== null) {
    var url = core.absoluteUrl(BASE + "/", core.decodeEntities(m[1]));
    if (!url || seen[url]) continue;
    seen[url] = true;
    out.push({ url: url, kind: "torrent" });
  }
  var magnet = /(magnet:\?xt=urn:btih:[^"'\s<]+)/gi;
  while ((m = magnet.exec(text)) !== null) {
    if (seen[m[1]]) continue;
    seen[m[1]] = true;
    out.push({ url: m[1], kind: "magnet" });
  }
  return out;
}

/* -------------------------------------------------------------- reproductores */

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
 * Ficha de película: pide /api/calidades por cada calidad y saca los enlaces
 * del player. Cae a los iframes del HTML si el endpoint no responde.
 * Devuelve también el HTML para reutilizar los .vtt.
 */
function movieServers(pageUrl) {
  return core.request(pageUrl, { headers: core.merge(HEADERS, { Referer: BASE + "/" }), timeout: 16000 }).then(function (res) {
    if (!res.ok || !res.text) return { servers: [], html: "" };
    var html = res.text;
    var csrf = (html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/i) || [])[1] || "";
    var ids = qualityIds(html).slice(0, 3);
    if (!ids.length || !csrf) {
      return { servers: episodeEmbeds(html).map(function (url) { return { url: url, lang: "LAT" }; }), html: html };
    }
    return Promise.all(
      ids.map(function (quality) {
        var body = "calidad_id=" + encodeURIComponent(quality.id) + "&_token=" + encodeURIComponent(csrf);
        return core
          .request(BASE + "/api/calidades", {
            method: "POST",
            headers: core.merge(HEADERS, {
              "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
              "X-Requested-With": "XMLHttpRequest",
              Origin: BASE,
              Referer: pageUrl,
            }),
            body: body,
            timeout: 13000,
            retries: 0,
          })
          .then(function (api) {
            if (!api.ok || !api.text) return [];
            return parseVideoMap(api.text).map(function (item) {
              return { url: item.url, lang: "LAT", quality: quality.label || "", referer: pageUrl };
            });
          })
          .catch(function () {
            return [];
          });
      })
    ).then(function (groups) {
      var servers = [];
      for (var i = 0; i < groups.length; i++) servers = servers.concat(groups[i]);
      if (!servers.length) {
        servers = episodeEmbeds(html).map(function (url) {
          return { url: url, lang: "LAT", referer: pageUrl };
        });
      }
      return { servers: servers, html: html };
    });
  });
}

/** Ficha de episodio: los iframes son el player (opción 1..4). */
function episodeServers(pageUrl) {
  return core.request(pageUrl, { headers: core.merge(HEADERS, { Referer: BASE + "/" }), timeout: 16000 }).then(function (res) {
    if (!res.ok || !res.text) return { servers: [], html: "" };
    var html = res.text;
    var servers = episodeEmbeds(html).map(function (url) {
      return { url: url, lang: "LAT", referer: pageUrl };
    });
    return { servers: servers, html: html };
  });
}

function resolveTarget(target) {
  var item = target || {};
  if (!item.url) return Promise.resolve(null);
  if (/^magnet:/i.test(item.url) || /\.torrent(\?|$)/i.test(item.url)) {
    return Promise.resolve({
      url: item.url,
      quality: "Torrent",
      lang: "LAT",
      server: item.kind === "magnet" ? "Magnet" : "Torrent",
      headers: {},
    });
  }
  if (/\.(m3u8|mp4)(\?|$)/i.test(item.url)) {
    return Promise.resolve({
      url: item.url,
      quality: item.quality || qualityOf(item.url),
      lang: item.lang,
      server: "Directo",
      headers: { "User-Agent": core.UA, Referer: item.referer || BASE + "/" },
    });
  }
  return resolvers.resolveOne(item.url).then(function (result) {
    if (!result) return null;
    result.lang = item.lang || result.lang;
    if (item.quality && /^(\d{3,4}p|4K)$/i.test(item.quality)) result.quality = item.quality;
    return result;
  });
}

function resolveTargets(targets) {
  var jobs = [];
  var seen = {};
  for (var i = 0; i < targets.length; i++) {
    var item = targets[i];
    if (!item || !item.url || seen[item.url]) continue;
    seen[item.url] = true;
    jobs.push(resolveTarget(item));
  }
  return Promise.all(jobs).then(function (list) {
    return list.filter(Boolean);
  });
}

/* --------------------------------------------------------------- subtítulos */

function siteSubs(html, pageUrl) {
  var text = String(html || "");
  var out = [];
  var re = /["']([^"']+\.(?:vtt|srt)(?:\?[^"']*)?)["']/gi;
  var m;
  while ((m = re.exec(text)) !== null) {
    var url = core.absoluteUrl(pageUrl || BASE + "/", core.decodeEntities(m[1]));
    if (!url) continue;
    var dup = false;
    for (var i = 0; i < out.length; i++) if (out[i].url === url) dup = true;
    if (dup) continue;
    out.push({ url: url, lang: "spa", label: "Español · ZonaLeRoS" });
    if (out.length >= 4) break;
  }
  return out;
}

function withSubs(streams, html, pageUrl, type, id, context) {
  if (!streams.length) return Promise.resolve(streams);
  var site = siteSubs(html, pageUrl || BASE + "/");
  return Promise.all([
    Promise.resolve(site),
    core.withTimeout(subs.fetchSubtitles(type, id, context), 6000, []).catch(function () {
      return [];
    }),
  ]).then(function (pair) {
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
  core.log("[ZonaLeRoS] petición", mediaType, tmdbId, season, episode);

  var watchPage = "";

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return null;
      return findEntry(tmdb, isMovie).then(function (found) {
        if (!found) {
          core.log("[ZonaLeRoS] sin coincidencia");
          return null;
        }
        core.log("[ZonaLeRoS] ficha", found.title);
        if (isMovie) {
          watchPage = found.url;
          return movieServers(found.url);
        }
        return core.request(found.url, { headers: HEADERS, timeout: 16000 }).then(function (res) {
          var href = res.ok ? episodeHref(res.text, t, e) : null;
          if (!href) return { servers: [], html: res.text || "" };
          watchPage = href;
          return episodeServers(href);
        });
      });
    })
    .then(function (ctx) {
      if (!ctx) return { list: [], html: "" };
      var targets = (ctx.servers || []).slice(0, 6);
      return resolveTargets(targets).then(function (list) {
        if (list.length) return { list: list, html: ctx.html };
        core.log("[ZonaLeRoS] sin player, se ofrecen las descargas");
        return { list: [], html: ctx.html };
      });
    })
    .then(function (res) {
      var streams = [];
      var ordered = core.sortByLang(res.list);
      for (var i = 0; i < ordered.length; i++) {
        var item = ordered[i];
        if (!item || !item.url) continue;
        var quality = item.quality && item.quality !== "Auto" ? item.quality : qualityOf(item.url);
        var server = item.server || resolvers.serverLabel(item.url);
        var lang = players.langLabel(item.lang || "LAT");
        var tag = isMovie ? "" : " · T" + t + "E" + e;
        streams.push(
          core.makeStream(
            "ZonaLeRoS · " + server,
            quality + " · " + lang + " · " + server + tag,
            item.url,
            quality,
            item.headers || {},
            "zonaleros"
          )
        );
      }
      core.log("[ZonaLeRoS] streams", streams.length);
      return withSubs(streams, res.html, watchPage || BASE + "/", isMovie ? "movie" : "series", "tmdb:" + tmdbId, {
        tmdbId: tmdbId,
        season: t,
        episode: e,
      });
    })
    .catch(function (err) {
      core.log("[ZonaLeRoS] error", err && err.message);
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
  var url = BASE + "/search?q=" + encodeURIComponent(query);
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
    similarity: similarity,
    parseSearch: parseSearch,
    pickEntry: pickEntry,
    episodeHref: episodeHref,
    deobfuscate: deobfuscate,
    parseVideoMap: parseVideoMap,
    parseCalidades: parseCalidades,
    qualityIds: qualityIds,
    episodeEmbeds: episodeEmbeds,
    downloads: downloads,
    searchProbe: searchProbe,
  },
};
