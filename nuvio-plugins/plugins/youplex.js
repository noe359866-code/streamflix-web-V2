/**
 * youplex.js — plugin de Nuvio para https://www.youplex.site
 *
 * La web usa el id de TMDB en sus URLs (/watch/movie/<slug>?id=<tmdb>), pero el
 * catálogo se resuelve en su API:
 *   GET /api/scrape?type=<movie|tv>&id=<tmdb>[&season=&episode=]
 *
 * Si la API pública contesta 403/500 (los binarios de la app firman el request
 * con HMAC), se reintenta con las cabeceras que espera Cloudflare y, como
 * último recurso, se sigue la cadena de la ficha del sitio.
 */
var core = require("../lib/core.js");
var subs = require("../lib/subs.js");
var cryptoLib = require("../lib/crypto.js");
var resolvers = require("../lib/resolvers.js");

var BASE = "https://www.youplex.site";
var API_BASE = "https://api.youplex.site";
var SCRAPER_SECRET = "yp_sw_v6_9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c";

function authHeaders(type, id) {
  var ts = String(Math.floor(Date.now() / 1000));
  var sig = cryptoLib.hmacSha256Hex(SCRAPER_SECRET, type + ":" + id + ":" + ts).slice(0, 32);
  return {
    "X-Scraper-Token": ts + "." + sig,
    "X-Requested-With": "XMLHttpRequest",
    Accept: "application/json",
    "User-Agent": core.UA,
    Origin: BASE,
    Referer: BASE + "/",
  };
}

/** Descifra los payloads `{encrypted:true, enc:{iv,data,tag}}` del backend. */
function decryptPayload(payload) {
  if (!payload || payload.encrypted !== true || !payload.enc) return payload;
  var enc = payload.enc || {};
  if (!enc.iv || !enc.data || !enc.tag) return null;
  var expected = cryptoLib.hmacSha256Hex(SCRAPER_SECRET, enc.iv + "." + enc.data).slice(0, 32);
  if (expected !== enc.tag) return null;
  var plain = cryptoLib.xorKeystream(cryptoLib.b64ToBytes(enc.data), SCRAPER_SECRET, enc.iv);
  try {
    var json = JSON.parse(cryptoLib.bytesToUtf8(plain));
    for (var key in json) payload[key] = json[key];
    delete payload.encrypted;
    delete payload.enc;
    return payload;
  } catch (e) {
    return null;
  }
}

function normalize(sources) {
  var out = [];
  for (var i = 0; i < (sources || []).length; i++) {
    var src = sources[i] || {};
    var url = src.url || src.rawUrl || src.proxyUrl;
    if (!url) continue;
    out.push({
      url: url,
      quality: src.quality || core.qualityFromUrl(url),
      server: src.server || src.name || "Youplex",
      headers: core.merge(
        { "User-Agent": core.UA, Referer: BASE + "/", Origin: BASE },
        src.headers || {}
      ),
    });
  }
  return out;
}

function callApi(type, tmdbId, season, episode) {
  var qs = "?type=" + type + "&id=" + encodeURIComponent(tmdbId) + "&_enc=1";
  if (type === "tv") qs += "&season=" + (season || 1) + "&episode=" + (episode || 1);
  var headers = authHeaders(type, String(tmdbId));

  return core
    .requestJson(API_BASE + "/scrape" + qs, { headers: headers, timeout: 25000 })
    .then(function (json) {
      if (json) return json;
      return core.requestJson(BASE + "/api/scrape" + qs, { headers: headers, timeout: 25000 });
    })
    .then(function (json) {
      if (!json) return null;
      var payload = decryptPayload(json);
      if (!payload || payload.success === false) return null;
      var list = normalize(payload.sources);
      if (!list.length && (payload.url || payload.stream)) {
        list = normalize([{ url: payload.url || payload.stream, quality: payload.quality, server: payload.server }]);
      }
      return list;
    })
    .catch(function () {
      return null;
    });
}

/**
 * Slug del sitio. Se arma con core.normalize porque
 * `String.prototype.normalize("NFD")` no está en el QuickJS de Nuvio.
 */
function slugOf(text) {
  return core
    .normalize(text || "")
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-");
}

/** Último recurso: ficha del sitio -> iframes -> resolutores. */
function fallbackFromSite(tmdb, isMovie, season, episode) {
  var slug = slugOf(tmdb.titles[0]);
  var path = isMovie ? "/watch/movie/" : "/watch/tv/";
  var url = BASE + path + slug + "?id=" + tmdb.tmdbId;
  if (!isMovie) url += "&sn=" + (season || 1) + "&ep=" + (episode || 1);
  return core.request(url, { headers: { "User-Agent": core.UA }, timeout: 18000 }).then(function (res) {
    if (!res.ok || !res.text) return [];
    var re = /<iframe[^>]+(?:data-src|src)=["']([^"']+)["']/gi;
    var embeds = [];
    var m;
    while ((m = re.exec(res.text)) !== null) {
      var embed = core.absoluteUrl(url, core.decodeEntities(m[1]));
      if (embed && embeds.indexOf(embed) === -1) embeds.push(embed);
    }
    return resolvers.resolveEmbedList(embeds, { concurrency: 3, budgetMs: 18000 }).then(normalize);
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  core.log("[Youplex] petición", mediaType, tmdbId, season, episode);

  return core
    .tmdbInfo(tmdbId, isMovie ? "movie" : "tv")
    .then(function (tmdb) {
      if (!tmdb) return [];
      return callApi(isMovie ? "movie" : "tv", tmdbId, season, episode).then(function (list) {
        if (list && list.length) return list;
        return fallbackFromSite(tmdb, isMovie, season, episode);
      });
    })
    .then(function (list) {
      var streams = [];
      var ordered = core.sortByLang(list);
      for (var i = 0; i < ordered.length; i++) {
        var item = ordered[i];
        if (!item || !item.url) continue;
        var quality = item.quality || core.qualityFromUrl(item.url);
        var server = item.server || "Youplex";
        streams.push(
          core.makeStream(
            "Youplex · " + server,
            quality + " · " + server + (isMovie ? "" : " · T" + season + "E" + episode),
            item.url,
            quality,
            item.headers,
            "youplex"
          )
        );
      }
      core.log("[Youplex] streams", streams.length);
      var unique = core.dedupe(streams);
      return subs.attach(unique, isMovie ? "movie" : "series", "tmdb:" + tmdbId, {
        tmdbId: tmdbId,
        season: isMovie ? null : season || 1,
        episode: isMovie ? null : episode || 1,
      }, 6000);
    })
    .catch(function (err) {
      core.log("[Youplex] error", err && err.message);
      return [];
    });
}

/** Diagnóstico (sólo dev/live.js): estado de la API externa de Youplex. */
function apiProbe(tmdbId) {
  var headers = authHeaders("movie", String(tmdbId));
  return core.requestJson(API_BASE + "/scrape?type=movie&id=" + encodeURIComponent(tmdbId) + "&_enc=1", {
    headers: headers,
    timeout: 15000,
    retries: 0,
  }).then(function (json) {
    if (!json) return "API sin JSON (caída o bloqueada)";
    var payload = decryptPayload(json);
    if (!payload) return "API responde pero el payload no descifra";
    return "API OK, sources: " + ((payload.sources || []).length);
  }).catch(function (e) {
    return "error: " + e.message;
  });
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
};

// Solo para pruebas locales (dev/offline.test.js); Nuvio ignora esta propiedad.
module.exports.__test = {
  decryptPayload: decryptPayload,
  authHeaders: authHeaders,
  normalize: normalize,
  slugOf: slugOf,
  apiProbe: apiProbe,
};
