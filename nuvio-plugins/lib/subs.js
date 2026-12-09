/**
 * subs.js — subtítulos en español para Nuvio, sin claves de API.
 *
 * Fuente: el add-on público OpenSubtitles v3 para Stremio
 *   /subtitles/<movie|series>/<ttId>[:s:e][/extras].json -> { subtitles: [...] }
 * Cada entrada trae `url` directa (subs5.strem.io), `lang` ISO-639-2 y el
 * nombre del release. Filtramos español primero (spa) e inglés después.
 *
 * Se usa de dos maneras:
 *  · getSubtitles(type, id, context)  -> recurso "subtitles" del manifest.
 *  · attach(streams, type, id, context) -> cada stream lleva su lista en
 *    `stream.subtitles`, así el reproductor las ofrece junto al vídeo aunque
 *    el usuario no tenga add-ons de subtítulos (Android y Apple TV).
 *
 * Nada de esto lanza: ante cualquier fallo devuelve [] y el vídeo sigue igual.
 */
var core = require("./core.js");

var OS_BASE = "https://opensubtitles-v3.strem.io";
var LABELS = { spa: "Español", eng: "Inglés", por: "Portugués" };
var WANTED = ["spa", "eng"];
var MAX = 12;

/** Normaliza el código de idioma que devuelve cada mirror. */
function normLang(value) {
  var key = String(value || "").toLowerCase().trim();
  if (!key || key === "und" || key === "unknown") return "";
  if (key === "es" || key === "esp" || key === "es-es" || key === "es-mx" || key === "spanish") return "spa";
  if (key === "en" || key === "english") return "eng";
  if (key === "pt" || key === "pob" || key === "pt-br" || key === "portuguese") return "por";
  if (/^[a-z]{2,3}$/.test(key)) return key;
  return "";
}

function labelOf(lang) {
  return LABELS[lang] || String(lang || "Sub").toUpperCase();
}

/** "spa" -> "es" (código ISO-639-1 que algunos reproductores prefieren). */
function iso2Of(lang) {
  if (lang === "spa" || lang === "es") return "es";
  if (lang === "eng" || lang === "en") return "en";
  if (lang === "por" || lang === "pt") return "pt";
  return String(lang || "");
}

/** "tt0903747:1:1" / "tt0133093" */
function imdbFromId(id) {
  var m = String(id || "").match(/tt\d{5,}/);
  return m ? m[0] : "";
}

function videoId(id, season, episode) {
  var imdb = imdbFromId(id);
  if (!imdb) return "";
  var rest = String(id || "").slice(String(id || "").indexOf(imdb) + imdb.length);
  var sm = rest.match(/:(\d+):(\d+)/);
  if (sm) return imdb + ":" + sm[1] + ":" + sm[2];
  if (season && episode) return imdb + ":" + parseInt(season, 10) + ":" + parseInt(episode, 10);
  return imdb;
}

/** Id numérico de TMDB -> IMDb con `external_ids` (una sola petición). */
function imdbFromTmdb(tmdbId, mediaType) {
  var kind = mediaType === "tv" || mediaType === "series" ? "tv" : "movie";
  var url =
    "https://api.themoviedb.org/3/" +
    kind +
    "/" +
    encodeURIComponent(tmdbId) +
    "/external_ids?api_key=" +
    core.tmdbKey();
  return core
    .requestJson(url, { timeout: 9000, retries: 0, headers: { Accept: "application/json" } })
    .then(function (data) {
      if (!data) return "";
      return data.imdb_id || (data.external_ids && data.external_ids.imdb_id) || "";
    })
    .catch(function () {
      return "";
    });
}

/**
 * Resuelve el id que pide la API de subtítulos.
 * Acepta "tt…", "tt…:s:e", "tmdb:123", "tmdb:123:1:1", "123" y el contexto
 * ({ tmdbId, season, episode, imdbId }).
 * Devuelve "" si no hay forma de identificarlo (mejor no llamar).
 */
function resolveVideoId(type, id, context) {
  var ctx = context || {};
  var isSeries = type === "series" || type === "tv";
  var raw = String(id || "");

  // Temporada/episodio: el contexto manda; si no, "…:s:e" dentro del id.
  var embedded = raw.match(/:(\d+):(\d+)\s*$/);
  var season = parseInt(ctx.season, 10) || (embedded ? parseInt(embedded[1], 10) : 0);
  var episode = parseInt(ctx.episode, 10) || (embedded ? parseInt(embedded[2], 10) : 0);

  function withEpisode(imdb) {
    if (isSeries && season && episode) return imdb + ":" + season + ":" + episode;
    return imdb;
  }

  var direct = imdbFromId(raw);
  if (direct) return Promise.resolve(withEpisode(direct));
  if (ctx.imdbId && imdbFromId(ctx.imdbId)) return Promise.resolve(withEpisode(imdbFromId(ctx.imdbId)));

  // "tmdb:123", "tmdb:123:1:1", "123" o context.tmdbId.
  var tmdb = core.tmdbIdOf(raw, ctx);
  if (!tmdb) return Promise.resolve("");
  return imdbFromTmdb(tmdb, isSeries ? "tv" : "movie").then(function (imdb) {
    return imdb ? withEpisode(imdb) : "";
  });
}

/** Stremio acepta extras opcionales en la ruta: filename, videoSize, videoHash. */
function extraPath(context) {
  var parts = [];
  if (context.filename) parts.push("filename=" + encodeURIComponent(context.filename));
  if (context.videoSize) parts.push("videoSize=" + context.videoSize);
  if (context.videoHash) parts.push("videoHash=" + encodeURIComponent(context.videoHash));
  return parts.length ? "/" + parts.join("&") : "";
}

/**
 * Descarga y filtra los subtítulos. Devuelve [{ url, lang, language, name }].
 *
 * OJO: la app sólo lee `url`, `language`, `name` y `headers`
 * (PluginSubtitleResult). `label` era un campo nuestro que Nuvio descartaba al
 * deserializar, así que el reproductor mostraba subtítulos sin nombre: se emite
 * `name` y se conserva `label` para las pruebas y para lectores antiguos.
 */
function fetchSubtitles(type, id, context) {
  var ctx = context || {};
  var isSeries = type === "series" || type === "tv";
  return resolveVideoId(type, id, ctx).then(function (vid) {
    if (!vid) return [];
    var url =
      OS_BASE +
      "/subtitles/" +
      (isSeries ? "series" : "movie") +
      "/" +
      encodeURIComponent(vid) +
      extraPath(ctx) +
      ".json";

    return core.requestJson(url, { timeout: 9000, retries: 0, headers: { Accept: "application/json" } }).then(function (data) {
      var list = (data && data.subtitles) || [];
      var out = [];
      var seen = {};

      for (var i = 0; i < list.length; i++) {
        var item = list[i] || {};
        var lang = normLang(item.lang || item.language);
        if (!item.url || !lang) continue;
        if (WANTED.indexOf(lang) === -1) continue;
        var key = lang + "|" + item.url;
        if (seen[key]) continue;
        seen[key] = true;
        var name = labelOf(lang) + " · " + (item.releaseGroup || item.releaseFormat || "OpenSubtitles");
        out.push({
          url: item.url,
          lang: lang,
          language: iso2Of(lang),
          name: name,
          label: name,
        });
      }

      out.sort(function (a, b) {
        return WANTED.indexOf(a.lang) - WANTED.indexOf(b.lang);
      });
      if (out.length > MAX) out = out.slice(0, MAX);
      core.log("[subs]", vid, out.length + "/" + list.length);
      return out;
    });
  });
}

/** getSubtitles() del manifest: nunca lanza. */
function getSubtitles(type, id, context) {
  return fetchSubtitles(type, id, context).catch(function (err) {
    core.log("[subs] error", err && err.message);
    return [];
  });
}

/**
 * Adjunta la lista a cada stream (`stream.subtitles`). Con presupuesto corto:
 * si los subtítulos tardan más de `budgetMs`, los streams salen sin ellos.
 */
function attach(streams, type, id, context, budgetMs) {
  var list = streams || [];
  if (!list.length) return Promise.resolve(list);
  return core
    .withTimeout(fetchSubtitles(type, id, context), budgetMs || 7000, [])
    .catch(function () {
      return [];
    })
    .then(function (subs) {
      if (!subs || !subs.length) return list;
      for (var i = 0; i < list.length; i++) {
        if (!list[i].subtitles) list[i].subtitles = subs.slice();
      }
      return list;
    });
}

module.exports = {
  getSubtitles: getSubtitles,
  fetchSubtitles: fetchSubtitles,
  attach: attach,
  resolveVideoId: resolveVideoId,
  normLang: normLang,
  iso2Of: iso2Of,
  imdbFromId: imdbFromId,
};
