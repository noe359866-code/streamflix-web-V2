/**
 * core.js — utilidades base del plugin Nuvio.
 *
 * Reglas duras del runtime (Hermes / QuickJS dentro de la app):
 *  - Nada de `async/await` en el archivo final: build.js transpila a generadores.
 *  - Nada de `require()` dinámico, `Buffer`, `crypto`, `URL`, `URLSearchParams`.
 *  - `fetch`, `console`, `setTimeout` existen. `atob`/`btoa` NO: el QuickJS de
 *    Nuvio no los trae, así que el base64 vive en lib/crypto.js. Además
 *    `TextDecoder`, `AbortController` y `Headers` tampoco están.
 */

/**
 * Clave de TMDB.
 *
 * Nuvio inyecta `globalThis.TMDB_API_KEY` (la del usuario o la suya por
 * defecto) ANTES de evaluar el bundle del plugin. Por eso la clave se lee en
 * tiempo de ejecución y NO se declara con `var` aquí: una declaración local
 * taparía la global y una clave revocada en la app dejaría al plugin sin
 * metadatos. Si la app no define ninguna (Node, tests), se usa la de reserva.
 */
var FALLBACK_TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";

function tmdbKey() {
  var injected = typeof TMDB_API_KEY === "string" ? TMDB_API_KEY : "";
  return injected || FALLBACK_TMDB_API_KEY;
}
var TMDB_BASE = "https://api.themoviedb.org/3";

var UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

var DEFAULT_TIMEOUT = 15000;

function log() {
  var parts = [];
  for (var i = 0; i < arguments.length; i++) parts.push(String(arguments[i]));
  try {
    console.log(parts.join(" "));
  } catch (e) {}
}

function sleep(ms) {
  return new Promise(function (resolve) {
    try {
      setTimeout(resolve, ms);
    } catch (e) {
      resolve();
    }
  });
}

/** fetch con timeout por carrera de promesas (Hermes no garantiza AbortController). */
function withTimeout(promise, ms, fallback) {
  if (typeof setTimeout === "undefined") return promise;
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      resolve(fallback === undefined ? null : fallback);
    }, ms);
    promise.then(
      function (value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function merge() {
  var out = {};
  for (var i = 0; i < arguments.length; i++) {
    var src = arguments[i];
    if (!src) continue;
    for (var key in src) {
      if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = src[key];
    }
  }
  return out;
}

/**
 * Orden estable de streams por idioma preferido: Latino > Castellano >
 * Subtitulado > resto. El API de los sitios no garantiza orden, así que sin
 * esto el primer resultado podía ser un subtitulado aunque existiera el latino.
 */
var LANG_ORDER = { LAT: 0, LATINO: 0, ESP: 1, CASTELLANO: 1, SUB: 2, VOSE: 2, ENG: 3 };

function langRank(lang) {
  var key = String(lang || "").toUpperCase();
  return Object.prototype.hasOwnProperty.call(LANG_ORDER, key) ? LANG_ORDER[key] : 9;
}

function sortByLang(list) {
  return (list || []).slice().sort(function (a, b) {
    var ra = langRank(a && (a.lang || a.language));
    var rb = langRank(b && (b.lang || b.language));
    return ra === rb ? 0 : ra < rb ? -1 : 1;
  });
}

/**
 * Presupuesto de tiempo para una búsqueda.
 *
 * Los sitios se prueban en serie (varios títulos, varios slugs, varios tipos de
 * post). Sin tope, un sitio lento podía encadenar 6 peticiones de 11 s y pasar
 * de un minuto; Nuvio corta el provider y el usuario acaba sin resultados.
 *
 *   var budget = core.deadline(9000);
 *   while (!budget.expired()) { … }
 *   budget.guard(promise, [])   // resuelve `[]` si se acaba el tiempo
 */
function deadline(ms) {
  var started = Date.now();
  // Ojo con `ms || 9000`: un 0 explícito es un presupuesto agotado, no "sin
  // valor". Se distingue undefined/null de 0.
  var total = ms === undefined || ms === null ? 9000 : Math.max(0, Number(ms) || 0);
  return {
    left: function () {
      return Math.max(0, total - (Date.now() - started));
    },
    expired: function () {
      return Date.now() - started >= total;
    },
    guard: function (promise, fallback) {
      var left = this.left();
      if (left <= 0) return Promise.resolve(fallback);
      return withTimeout(promise, left, fallback);
    },
  };
}

/**
 * Petición HTTP con reintentos y cabeceras de navegador.
 * Devuelve { ok, status, url, text, headers } y nunca lanza salvo que se pida.
 */
function request(url, opts) {
  var o = opts || {};
  var headers = merge(
    {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
      "Upgrade-Insecure-Requests": "1",
    },
    o.headers
  );
  var init = { method: o.method || "GET", headers: headers, redirect: "follow" };
  if (o.body !== undefined && o.body !== null) init.body = o.body;

  var retries = o.retries === undefined ? 1 : o.retries;
  var timeout = o.timeout || DEFAULT_TIMEOUT;
  var attempt = 0;

  function once() {
    attempt += 1;
    var job = fetch(url, init).then(function (res) {
      return res.text().then(function (text) {
        return {
          ok: !!(res && res.ok !== false && (!res.status || (res.status >= 200 && res.status < 400))),
          status: res ? res.status : 0,
          url: (res && res.url) || url,
          text: text || "",
          headers: res && res.headers && res.headers.get ? res.headers : null,
        };
      });
    });
    var failed = function () {
      return { ok: false, status: 0, url: url, text: "", headers: null };
    };
    var retryOrFail = function () {
      if (attempt <= retries) return sleep(350 * attempt).then(once);
      return failed();
    };
    // El timeout resuelve null; un error de red debe reintentar y no lanzar nunca.
    return withTimeout(
      job.catch(function () {
        return null;
      }),
      timeout,
      null
    ).then(function (res) {
      return res || retryOrFail();
    });
  }

  return once().catch(function (err) {
    if (attempt <= retries) return sleep(350 * attempt).then(once);
    log("[http] error", url, err && err.message);
    return { ok: false, status: 0, url: url, text: "", headers: null };
  });
}

function requestJson(url, opts) {
  return request(url, opts).then(function (res) {
    if (!res.ok || !res.text) return null;
    try {
      return JSON.parse(res.text);
    } catch (e) {
      return null;
    }
  });
}

function originOf(url) {
  var m = String(url || "").match(/^(https?:\/\/[^\/]+)/i);
  return m ? m[1] : "";
}

function absoluteUrl(base, relative) {
  var value = String(relative || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (value.indexOf("//") === 0) return "https:" + value;
  var origin = originOf(base);
  if (value.charAt(0) === "/") return origin + value;
  var clean = String(base || "").split("?")[0].split("#")[0];
  var slash = clean.lastIndexOf("/");
  return clean.slice(0, slash + 1) + value;
}

function decodeEntities(value) {
  return String(value || "")
    .replace(/&#x([0-9a-f]+);/gi, function (m, hex) {
      return String.fromCharCode(parseInt(hex, 16));
    })
    .replace(/&#(\d+);/g, function (m, dec) {
      return String.fromCharCode(parseInt(dec, 10));
    })
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripTags(value) {
  return decodeEntities(String(value || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** "Spider-Man: No Way Home (2021)" -> "spider man no way home" */
function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[\u00e1\u00e0\u00e4\u00e2\u00e3]/g, "a")
    .replace(/[\u00e9\u00e8\u00eb\u00ea]/g, "e")
    .replace(/[\u00ed\u00ec\u00ef\u00ee]/g, "i")
    .replace(/[\u00f3\u00f2\u00f6\u00f4]/g, "o")
    .replace(/[\u00fa\u00f9\u00fc\u00fb]/g, "u")
    .replace(/\u00f1/g, "n")
    .replace(/\u00e7/g, "c")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function yearOf(value) {
  var m = String(value || "").match(/(19|20)\d{2}/);
  return m ? parseInt(m[0], 10) : 0;
}

function cleanTitle(value) {
  return stripTags(value)
    .replace(/^ver\s+/i, "")
    .replace(/\s+online$/i, "")
    .replace(/\s+en\s+hd$/i, "")
    .replace(/\s+completa$/i, "")
    .trim();
}

function metaContent(html, property) {
  var re = new RegExp(
    '<meta[^>]+(?:property|name)=["\']' + property + '["\'][^>]*content=["\']([^"\']*)["\']',
    "i"
  );
  var m = String(html || "").match(re);
  if (m) return decodeEntities(m[1]);
  var re2 = new RegExp(
    '<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + property + '["\']',
    "i"
  );
  var m2 = String(html || "").match(re2);
  return m2 ? decodeEntities(m2[1]) : "";
}

function titleFromHtml(html) {
  var og = metaContent(html, "og:title");
  if (og) return cleanTitle(og);
  var m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? cleanTitle(m[1]) : "";
}

/** Puntúa un resultado del sitio contra los títulos/año que dio TMDB. */
function scoreCandidate(candidate, tmdb, isMovie) {
  var score = 0;
  var name = normalize(candidate.title);
  if (!name) return -1;
  if (candidate.kind && isMovie && candidate.kind !== "movie") score -= 25;
  if (candidate.kind && !isMovie && candidate.kind !== "series") score -= 25;

  var titles = tmdb.titles || [];
  for (var i = 0; i < titles.length; i++) {
    var q = normalize(titles[i]);
    if (!q) continue;
    if (name === q) {
      score += 100;
      break;
    }
    if (name.indexOf(q) === 0 || q.indexOf(name) === 0) {
      score += 45;
    } else if (name.indexOf(q) >= 0 || q.indexOf(name) >= 0) {
      score += 25;
    }
  }
  if (score <= 0) return -1;

  var diff = Math.abs((tmdb.year || 0) - (candidate.year || 0));
  if (tmdb.year && candidate.year) {
    if (diff === 0) score += 60;
    else if (diff === 1) score += 30;
    else if (diff <= 2) score += 5;
    else score -= 30;
  }
  score += Math.max(0, 12 - (candidate.index || 0) * 2);
  return score;
}

function pickCandidate(list, tmdb, isMovie, minScore) {
  var best = null;
  var bestScore = -1;
  for (var i = 0; i < (list || []).length; i++) {
    var item = list[i];
    item.index = i;
    var score = scoreCandidate(item, tmdb, isMovie);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  if (best && bestScore >= (minScore === undefined ? 40 : minScore)) return best;
  return null;
}

/**
 * Metadatos TMDB traducidos al español + títulos alternativos para buscar en
 * el sitio. Se cachean en memoria: Nuvio puede pedir varios providers para el
 * mismo título y no tiene sentido repetir la petición a TMDB.
 */
var TMDB_CACHE = {};
var TMDB_CACHE_MAX = 40;
var TMDB_CACHE_TTL = 30 * 60 * 1000;

function tmdbInfo(tmdbId, mediaType) {
  var kind = mediaType === "tv" ? "tv" : "movie";
  var cacheKey = kind + ":" + tmdbId;
  var hit = TMDB_CACHE[cacheKey];
  if (hit && Date.now() - hit.at < TMDB_CACHE_TTL) {
    return Promise.resolve(hit.info ? merge({}, hit.info, { titles: hit.info.titles.slice() }) : null);
  }

  var url =
    TMDB_BASE +
    "/" +
    kind +
    "/" +
    encodeURIComponent(tmdbId) +
    "?api_key=" +
    tmdbKey() +
    "&language=es-MX&append_to_response=alternative_titles,external_ids";

  return requestJson(url, { timeout: 12000, retries: 0, headers: { Accept: "application/json" } })
    .then(function (data) {
      if (!data) {
        TMDB_CACHE[cacheKey] = { at: Date.now(), info: null };
        return null;
      }
      var titles = [];
      var push = function (value) {
        var text = String(value || "").trim();
        if (!text) return;
        for (var i = 0; i < titles.length; i++) {
          if (normalize(titles[i]) === normalize(text)) return;
        }
        if (titles.length < 8) titles.push(text);
      };
      push(data.title || data.name);
      push(data.original_title || data.original_name);
      var alt = (data.alternative_titles && (data.alternative_titles.titles || data.alternative_titles.results)) || [];
      for (var i = 0; i < alt.length; i++) push(alt[i] && alt[i].title);

      var info = {
        titles: titles,
        year: yearOf(data.release_date || data.first_air_date),
        tmdbId: parseInt(tmdbId, 10),
        mediaType: kind,
        imdb: (data.external_ids && data.external_ids.imdb_id) || data.imdb_id || "",
      };

      // Limpieza simple: si el mapa crece, se tira lo más viejo.
      var keys = [];
      for (var key in TMDB_CACHE) {
        if (Object.prototype.hasOwnProperty.call(TMDB_CACHE, key)) keys.push(key);
      }
      if (keys.length >= TMDB_CACHE_MAX) {
        delete TMDB_CACHE[keys[0]];
      }
      TMDB_CACHE[cacheKey] = { at: Date.now(), info: info };
      return merge({}, info, { titles: titles.slice() });
    })
    .catch(function () {
      return null;
    });
}

/** Lista de títulos a probar: primero el español, si no hay info cae a null. */
function searchTitles(tmdb, fallbackTitle) {
  if (tmdb && tmdb.titles && tmdb.titles.length) return tmdb.titles.slice(0, 5);
  return fallbackTitle ? [fallbackTitle] : [];
}


/**
 * Extrae "tarjetas" de resultados de una página de búsqueda.
 * opts.kindOf(href) debe devolver "movie" | "series" | null; así cada sitio
 * decide qué rutas son fichas válidas.
 */
function extractCards(html, opts) {
  var options = opts || {};
  var text = String(html || "");
  var re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,240}?)<\/a>/gi;
  var out = [];
  var seen = {};
  var m;
  while ((m = re.exec(text)) !== null) {
    var href = decodeEntities(m[1]);
    var kind = options.kindOf ? options.kindOf(href) : null;
    if (!kind) continue;
    var clean = href.split("#")[0].split("?")[0].replace(/\/+$/, "");
    var slug = clean.split("/").pop();
    if (!slug || seen[slug]) continue;
    seen[slug] = true;

    // Ventana alrededor del enlace: la tarjeta suele envolverlo.
    var from = Math.max(0, m.index - 400);
    var windowText = text.slice(from, m.index + (options.window || 900));

    var title = stripTags(m[2] || "");
    if (!title) {
      var heading = windowText.match(/<h[1-6][^>]*>([\s\S]{0,200}?)<\/h[1-6]>/i);
      if (heading) title = stripTags(heading[1]);
    }
    if (!title) {
      var img = windowText.match(/<img[^>]+alt=["']([^"']+)["']/i);
      if (img) title = decodeEntities(img[1]);
    }
    if (!title) {
      var attr = m[0].match(/title=["']([^"']+)["']/i);
      if (attr) title = decodeEntities(attr[1]);
    }
    if (!title) title = slug.replace(/-[A-Za-z0-9]{6}$/, "").replace(/-\d{4}$/, "").replace(/[-_]/g, " ");

    // El año suele ir después del enlace, dentro de la misma tarjeta.
    var aheadText = text.slice(m.index, m.index + (options.window || 900));
    var yearMatch = aheadText.match(/\b(19|20)\d{2}\b/);
    if (!yearMatch) {
      var behindText = text.slice(from, m.index);
      var behindMatch = behindText.match(/\b(19|20)\d{2}\b/);
      yearMatch = behindMatch;
    }
    out.push({
      title: cleanTitle(title),
      kind: kind,
      slug: slug,
      href: /^https?:/i.test(href) ? href : "",
      path: clean,
      year: yearMatch ? parseInt(yearMatch[0], 10) : 0,
    });
  }
  return out;
}

function qualityFromUrl(url) {
  var m = String(url || "").match(/[_\-\/\.](\d{3,4})p(?:[_\-\/\.]|$)/i);
  if (m) return m[1] + "p";
  var s = String(url || "").toLowerCase();
  if (s.indexOf("2160") >= 0 || s.indexOf("4k") >= 0) return "4K";
  if (s.indexOf("1080") >= 0) return "1080p";
  if (s.indexOf("720") >= 0) return "720p";
  if (s.indexOf("480") >= 0) return "480p";
  return "Auto";
}

/* ------------------------------------------- cabeceras de reproducción (403) */

/**
 * Hosts de CDN que RECHAZAN `Referer`/`Origin`: si llegan, responden 403.
 * vimeos/vimeus validan la firma de la URL y cualquier Referer la invalida.
 */
var NO_REFERER_HOSTS = /vimeos|vimeus|vms\.sh/i;

/** Hosts que, al contrario, EXIGEN el `Referer` del sitio del embed. */
var NEEDS_REFERER_HOSTS =
  /vidhide|minochinos|dintezuvio|dramiyos|hidephp|vhide|streamwish|hlswish|strwish|hglink|ghbrisk|awish|flaswish|filemoon|moonplayer|filelions|lulustream|luluvdo|waaw|netu|voe|streamtape|strtape|goodstream|vidara/i;

/**
 * cabeceras de reproducción: LA pieza que decide si el stream da 403.
 *
 * El plugin resuelve el `.m3u8` con cabeceras correctas, pero al reproductor de
 * Nuvio sólo le llega lo que se emite en `stream.headers` (la app lo convierte
 * en `behaviorHints.proxyHeaders.request` y lo aplica al manifiesto y a cada
 * segmento). Si ahí sobra un `Referer` (vimeos) o falta (VidHide/StreamWish/
 * VOE/Netu) el CDN responde **403 al reproducir** aunque la búsqueda haya
 * funcionado: son dos peticiones distintas.
 *
 * Es el único punto donde se decide, para no repetir la regla en cada provider:
 *   · quita `Referer`/`Origin` en los CDN que los rechazan;
 *   · deja UN solo `User-Agent` (el que el embed aceptó al resolver);
 *   · pone el `Referer` del embed sólo donde el CDN lo exige;
 *   · conserva `X-XVS-Playback` (credencial del vimeos nuevo) y `Cookie`.
 */
function playbackHeaders(url, resolvedHeaders, fallback) {
  var target = String(url || "");
  var extra = fallback || {};
  var source = resolvedHeaders || {};
  var out = {};
  var key;
  var referer = "";

  for (key in source) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    var name = String(key).trim();
    if (!name) continue;
    if (/^origin$/i.test(name)) continue; // nunca se reenvía
    if (/^referer$/i.test(name)) {
      if (!referer) referer = source[key];
      continue;
    }
    if (/^user-agent$/i.test(name)) continue; // se recompone abajo
    out[name] = source[key];
  }

  var ua = "";
  for (key in source) {
    if (Object.prototype.hasOwnProperty.call(source, key) && /^user-agent$/i.test(key)) {
      ua = source[key];
      break;
    }
  }
  out["User-Agent"] = ua || UA;

  if (!NO_REFERER_HOSTS.test(target)) {
    if (!referer) referer = extra.referer || "";
    if (referer) out.Referer = referer;
  }

  if (extra.cookie && !out.Cookie) out.Cookie = extra.cookie;
  return out;
}

/** ¿El CDN de esa URL castiga el Referer? (diagnóstico) */
function rejectsReferer(url) {
  return NO_REFERER_HOSTS.test(String(url || ""));
}

/** ¿El CDN de esa URL exige un Referer de sitio? (diagnóstico) */
function needsReferer(url) {
  return NEEDS_REFERER_HOSTS.test(String(url || ""));
}

/**
 * ¿Es una playlist HLS? No basta con `.m3u8`: vimeos/vimeus y varios CDN
 * sirven el manifiesto en rutas sin extensión (`/hls2/<id>/_h/index-v1-a1`,
 * `?type=m3u8`, `/playlist/…`). Sin detectarlas `makeStream` emitía el stream
 * como `mp4`, Nuvio lo abría como MP4 y el CDN respondía 403/404 al
 * reproductor aunque el scraping hubiera funcionado.
 */
function isHls(url) {
  var u = String(url || "");
  return (
    /\.m3u8(\?|$)/i.test(u) ||
    /\/(?:hls|hls2|hls3|playlist|master)(?:\/|\?|$)/i.test(u) ||
    /(?:^|[?&])(?:type|format|ext)=m3u8(?:&|$)/i.test(u) ||
    /index-v1-a1/i.test(u)
  );
}

/** Extrae el id de TMDB de "tmdb:123", "123" o de un contexto con tmdbId. */
function tmdbIdOf(id, context) {
  var raw = String((context && context.tmdbId) || id || "");
  var direct = raw.match(/^tmdb:(\d+)/i) || raw.match(/^(\d+)$/);
  if (direct) return direct[1];
  var anywhere = raw.match(/tmdb:(\d+)/i);
  return anywhere ? anywhere[1] : "";
}

/**
 * Crea el stream con la forma que espera Nuvio:
 *   { name, title, url, quality, headers, provider, type }
 * `provider` es el id del scraper y `type` el contenedor (m3u8/mp4/mkv/torrent):
 * Nuvio los usa para ordenar y para decidir el reproductor.
 */
function makeStream(name, title, url, quality, headers, providerId) {
  var type = "mp4";
  if (isHls(url)) type = "m3u8";
  else if (/\.mkv(\?|$)/i.test(String(url || ""))) type = "mkv";
  else if (/^magnet:/i.test(String(url || "")) || /\.torrent(\?|$)/i.test(String(url || ""))) type = "torrent";
  // Punto único: ninguna cabecera prohibida (Referer en vimeos) ni User-Agent
  // duplicado sale al reproductor. Si el provider pasó un Referer de más, el
  // CDN daba 403 al reproducir aunque el scraping hubiera funcionado.
  var playHeaders = headers && type !== "torrent" ? playbackHeaders(url, headers) : headers || {};
  var stream = {
    name: name,
    title: title,
    url: url,
    quality: quality || qualityFromUrl(url),
    headers: playHeaders,
    type: type,
  };
  if (providerId) stream.provider = providerId;
  return stream;
}

/** Deduplica emitiendo solo la primera aparición de cada URL. */
function dedupe(streams) {
  var seen = {};
  var out = [];
  for (var i = 0; i < (streams || []).length; i++) {
    var stream = streams[i];
    if (!stream || !stream.url) continue;
    var key = String(stream.url).split("|")[0];
    if (seen[key]) continue;
    seen[key] = true;
    out.push(stream);
  }
  return out;
}

module.exports = {
  FALLBACK_TMDB_API_KEY: FALLBACK_TMDB_API_KEY,
  tmdbKey: tmdbKey,
  UA: UA,
  DEFAULT_TIMEOUT: DEFAULT_TIMEOUT,
  log: log,
  sleep: sleep,
  withTimeout: withTimeout,
  deadline: deadline,
  langRank: langRank,
  sortByLang: sortByLang,
  merge: merge,
  request: request,
  requestJson: requestJson,
  originOf: originOf,
  absoluteUrl: absoluteUrl,
  decodeEntities: decodeEntities,
  stripTags: stripTags,
  normalize: normalize,
  yearOf: yearOf,
  cleanTitle: cleanTitle,
  extractCards: extractCards,
  metaContent: metaContent,
  titleFromHtml: titleFromHtml,
  scoreCandidate: scoreCandidate,
  pickCandidate: pickCandidate,
  tmdbInfo: tmdbInfo,
  tmdbIdOf: tmdbIdOf,
  searchTitles: searchTitles,
  qualityFromUrl: qualityFromUrl,
  isHls: isHls,
  makeStream: makeStream,
  playbackHeaders: playbackHeaders,
  rejectsReferer: rejectsReferer,
  needsReferer: needsReferer,
  dedupe: dedupe,
};
