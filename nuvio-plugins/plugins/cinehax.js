/**
 * cinehax.js — plugin de Nuvio para https://cinehax.com
 *
 * El sitio indexa su catálogo por el id de TMDB y **ignora el slug**: con
 *   /pelicula/<tmdb>-x/            y   /serie/<tmdb>-x/temporada-1/episodio-1/
 * devuelve el título correcto (comprobado: 912649-x -> Venom: El último baile;
 * 1396-x -> Breaking Bad T1E1 «Principio del fin»). Así que no hay buscador ni
 * slug que adivinar: se va directo por id.
 *
 * Ventaja frente a VideoAPI: la ficha publica **muchos más servidores**. Para
 * Breaking Bad T1E1 anunciaba 20 (Vimeos, VidHide, StreamWish ×3, VOE,
 * FileMoon, StreamTape, UnLimPlay…) en latino/castellano/subtitulado, así que
 * si un host cae los demás siguen sirviendo. Todos esos hosts ya tienen
 * resolver propio en lib/resolvers.js.
 *
 * La ficha trae los enlaces en atributos `data-*` (algunos en base64) dentro
 * del HTML; se recogen tanto esos como los <iframe> directos y se resuelven
 * con la cadena normal.
 *
 * Desde finales de 2025 el sitio cambió: la lista de servidores ya NO viene en
 * el HTML (se pinta con JS, "Espere, cargando lista de servidores…") y el único
 * reproductor es UnLimPlay. Por eso el plugin:
 *   1. busca igualmente iframes/data-* (por si vuelve el formato antiguo);
 *   2. si no hay nada, cae al player por id de TMDB de UnLimPlay, que
 *      `lib/resolvers.js` sabe abrir (ver resolveUnlimplay).
 */
var core = require("../lib/core.js");
var resolvers = require("../lib/resolvers.js");
var subs = require("../lib/subs.js");

var BASE = "https://cinehax.com";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
  Referer: BASE + "/",
};

/** URL de la ficha: el slug es decorativo, el sitio sólo mira el id. */
function pageUrlFor(tmdbId, isMovie, season, episode) {
  var id = encodeURIComponent(String(tmdbId));
  if (isMovie) return BASE + "/pelicula/" + id + "-x/";
  return (
    BASE +
    "/serie/" +
    id +
    "-x/temporada-" +
    encodeURIComponent(String(season || 1)) +
    "/episodio-" +
    encodeURIComponent(String(episode || 1)) +
    "/"
  );
}

/**
 * Player por id de TMDB de UnLimPlay, el que usa CineHax en su formato nuevo.
 * Documentado por el propio sitio: `/f/embed/movie/<tmdb>` y
 * `/f/embed/tv/<tmdb>/<temporada>/<episodio>`.
 */
function unlimplayUrlFor(tmdbId, isMovie, season, episode) {
  var id = encodeURIComponent(String(tmdbId));
  if (isMovie) return "https://unlimplay.com/f/embed/movie/" + id;
  return (
    "https://unlimplay.com/f/embed/tv/" +
    id +
    "/" +
    encodeURIComponent(String(season || 1)) +
    "/" +
    encodeURIComponent(String(episode || 1))
  );
}

/**
 * base64 propio (sin atob, que no existe en QuickJS): descarta los caracteres
 * que no pertenecen al alfabeto y decodifica de 6 en 6 bits.
 */
function b64decode(text) {
  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var out = "";
  var buffer = 0;
  var bits = 0;
  var raw = String(text || "");
  for (var i = 0; i < raw.length; i++) {
    var value = alphabet.indexOf(raw.charAt(i));
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
}

/**
 * Un valor de `data-*` puede ser una URL normal o una URL en base64 (el sitio
 * usa las dos). Se acepta lo que empiece por http(s) tras decodificar.
 */
function asUrl(value) {
  var raw = core.decodeEntities(String(value || "").trim());
  if (!raw) return "";
  if (raw.indexOf("//") === 0) raw = "https:" + raw;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.length >= 16 && /^[A-Za-z0-9+/=]+$/.test(raw)) {
    var decoded = b64decode(raw).trim();
    if (decoded.indexOf("//") === 0) decoded = "https:" + decoded;
    if (/^https?:\/\//i.test(decoded)) return decoded;
  }
  return "";
}

/**
 * Hosts que son publicidad/analítica, no reproductores.
 *
 * OJO con unlimplay: es el ÚNICO reproductor que CineHax usa desde finales de
 * 2025 (`unlimplay.com/f/embed/movie/<tmdb>`). Antes se descartaba entero con
 * `unlimplay\.com` en esta lista, así que el provider devolvía 0 streams aunque
 * la ficha se descargara bien. Ahora sólo se descarta su carpeta de imágenes.
 */
var SKIP = /(?:google|gstatic|facebook|twitter|adsanalytics|doubleclick|cloudflare|unlimplay\.com\/img|flagcdn|image\.tmdb|schema\.org|w3\.org)/i;

/**
 * Enlaces de reproducción de la ficha. Se leen:
 *   · <iframe src|data-src>
 *   · cualquier atributo data-* con una URL (o base64 de una URL)
 * y se descartan los del propio cinehax (son la ficha, no el vídeo).
 */
function embedsOf(html, pageUrl) {
  var out = [];
  var text = String(html || "");
  var seen = {};

  function push(url) {
    if (!url) return;
    if (SKIP.test(url)) return;
    if (/^https?:\/\/(?:www\.)?cinehax\.com/i.test(url)) return;
    if (seen[url]) return;
    seen[url] = true;
    out.push(url);
  }

  var iframeRe = /<iframe\b[^>]*>/gi;
  var tag;
  while ((tag = iframeRe.exec(text)) !== null) {
    var src =
      (tag[0].match(/\bsrc=["']([^"']+)["']/i) || [])[1] ||
      (tag[0].match(/\bdata-src=["']([^"']+)["']/i) || [])[1];
    if (src) push(asUrl(src) || core.absoluteUrl(pageUrl || BASE, src));
  }

  var dataRe = /\bdata-[a-z0-9-]+=["']([^"']{12,})["']/gi;
  var attr;
  while ((attr = dataRe.exec(text)) !== null) {
    var url = asUrl(attr[1]);
    if (url) push(url);
  }

  return out;
}

function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  core.log("[CineHax] petición", mediaType, tmdbId, season, episode);

  var id = core.tmdbIdOf(tmdbId, { tmdbId: tmdbId });
  if (!id) {
    core.log("[CineHax] sin id de TMDB");
    return Promise.resolve([]);
  }

  var pageUrl = pageUrlFor(id, isMovie, season, episode);

  return core
    .request(pageUrl, { headers: HEADERS, timeout: 18000 })
    .then(function (res) {
      if (!res || !res.ok || !res.text) {
        core.log("[CineHax] ficha sin respuesta", res && res.status);
        return [];
      }
      // Sin esto el HTML es un muro de Cloudflare: no es un fallo nuestro.
      if (/just a moment|cf-browser-verification|challenge-platform/i.test(res.text)) {
        core.log("[CineHax] Cloudflare");
        return [];
      }
      var embeds = embedsOf(res.text, pageUrl);
      core.log("[CineHax] embeds", embeds.length);
      // Formato nuevo: la ficha no publica los servidores (los pinta por JS) y
      // el único reproductor es UnLimPlay. Se entra por su player por id.
      if (!embeds.length) {
        var unlim = unlimplayUrlFor(id, isMovie, season, episode);
        core.log("[CineHax] respaldo UnLimPlay", unlim);
        embeds = [unlim];
      }
      return resolvers.resolveEmbedList(embeds, { concurrency: 4, budgetMs: 20000 });
    })
    .then(function (found) {
      var list = found || [];
      var streams = [];
      var ordered = core.sortByLang(list);
      for (var i = 0; i < ordered.length; i++) {
        var item = ordered[i];
        if (!item || !item.url) continue;
        var quality = item.quality || core.qualityFromUrl(item.url);
        var server = item.server || resolvers.serverLabel(item.url);
        streams.push(
          core.makeStream(
            "CineHax · " + server,
            quality + " · " + server + (isMovie ? "" : " · T" + (season || 1) + "E" + (episode || 1)),
            item.url,
            quality,
            item.headers,
            "cinehax"
          )
        );
      }
      core.log("[CineHax] streams", streams.length);
      var unique = core.dedupe(streams);
      return subs.attach(
        unique,
        isMovie ? "movie" : "series",
        "tmdb:" + id,
        {
          tmdbId: id,
          season: isMovie ? null : season || 1,
          episode: isMovie ? null : episode || 1,
        },
        6000
      );
    })
    .catch(function (err) {
      core.log("[CineHax] error", err && err.message);
      return [];
    });
}

/** Prueba de humo en vivo (ver nota en videoapp.js: siempre devuelve texto). */
function searchProbe(tmdb, isMovie, season, episode) {
  var id = core.tmdbIdOf("", tmdb) || (tmdb && tmdb.id) || "912649";
  var url = pageUrlFor(id, isMovie !== false, season, episode);
  return core
    .request(url, { headers: HEADERS, timeout: 15000, retries: 0 })
    .then(function (res) {
      if (!res) return "sin respuesta";
      if (!res.ok) return "HTTP " + res.status + " (bloqueado o caído)";
      var html = res.text || "";
      if (/just a moment|cf-browser-verification|challenge-platform/i.test(html)) {
        return "HTTP " + res.status + " [WAF-Cloudflare]";
      }
      var embeds = embedsOf(html, url);
      var title = core.titleFromHtml(html);
      // El formato nuevo no publica la lista: se informa de que se usa el
      // respaldo UnLimPlay, para no leer "0 embeds" como un fallo del parser.
      var mode = embeds.length
        ? embeds.length + " embeds"
        : /cargando lista de servidores|unlimplay/i.test(html)
          ? "lista por JS -> respaldo UnLimPlay"
          : "0 embeds";
      return (
        "HTTP 200, " +
        html.length +
        " bytes" +
        (title ? ", título '" + title + "'" : "") +
        ", " +
        mode
      );
    })
    .catch(function (e) {
      return "error: " + e.message;
    });
}

module.exports = {
  getStreams: getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    pageUrlFor: pageUrlFor,
    unlimplayUrlFor: unlimplayUrlFor,
    b64decode: b64decode,
    asUrl: asUrl,
    embedsOf: embedsOf,
    searchProbe: searchProbe,
  },
};
