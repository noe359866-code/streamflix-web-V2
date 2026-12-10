/**
 * resolvers.js — convierte páginas de reproductores (iframes) en HLS jugable.
 *
 * Cadenas cubiertas, en orden de preferencia:
 *   vidhide / minochinos / dintezuvio · packer P.A.C.K.E.R. -> links.hls4|hls2
 *   vimeos.net / s*.vimeos.net / .zip    · grant {credential,url} -> master .m3u8
 *                                         (el host del grant se respeta tal cual)
 *   streamwish / filemoon / filelions   · packer -> master .m3u8
 *   netu (waaw.to)                      · JS con src: '...m3u8'
 *   voe.sx                              · redirect + JSON con file/m3u8
 *   genérico                            · busca .m3u8/.mp4 en el HTML
 *
 * Todo devuelve { url, quality, headers, server } o null. Nunca lanza.
 */

var core = require("./core.js");
var cryptoLib = require("./crypto.js");

var UA = core.UA;

/* Cabeceras de reproducción: viven en core.js (makeStream las aplica siempre). */
var playbackHeaders = core.playbackHeaders;
var rejectsReferer = core.rejectsReferer;
var needsReferer = core.needsReferer;

var HOST_LABELS = [
  [/unlimplay/i, "UnLimPlay"],
  [/vimeus/i, "Vimeus"],
  [/vimeos/i, "Vimeos"],
  [/mokame|mokahy/i, "Moka"],
  [/vidhide|minochinos|dintezuvio|dramiyos|vhide|hidephp/i, "VidHide"],
  [/streamwish|hlswish|strwish|hglink|ghbrisk|swish|awish|flaswish|wishembed/i, "StreamWish"],
  [/filemoon|moonplayer/i, "Filemoon"],
  [/filelions|lulustream|luluvdo/i, "Lulu"],
  [/voe/i, "VOE"],
  [/waaw|netu/i, "Netu"],
  [/goodstream/i, "GoodStream"],
  [/streamtape|strtape/i, "Streamtape"],
  [/dood/i, "Dood"],
  [/ok\.ru/i, "Ok.ru"],
  [/embed69/i, "Embed69"],
  [/xupalace|xupalace/i, "Xupalace"],
  [/vidara/i, "Vidara"],
  [/vibuxer|byse|myvidplay/i, "Vibuxer"],
];

function serverLabel(url) {
  var host = String(url || "");
  for (var i = 0; i < HOST_LABELS.length; i++) {
    if (HOST_LABELS[i][0].test(host)) return HOST_LABELS[i][1];
  }
  var m = host.match(/^https?:\/\/([^\/]+)/i);
  if (!m) return "Online";
  var parts = m[1].replace(/^www\./, "").split(".");
  return parts.length > 1 ? parts[parts.length - 2] : m[1];
}

/* ------------------------------------------------------- P.A.C.K.E.R. unpack */

var ALPHA_62 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
var ALPHA_95 =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";

function unbase(word, radix) {
  if (radix <= 36) {
    var n = parseInt(word, radix);
    return isNaN(n) ? -1 : n;
  }
  var alphabet = radix <= 62 ? ALPHA_62.slice(0, radix) : ALPHA_95.slice(0, radix);
  var value = 0;
  for (var i = 0; i < word.length; i++) {
    var digit = alphabet.indexOf(word.charAt(i));
    if (digit < 0) return -1;
    value = value * radix + digit;
  }
  return value;
}

function unpackPayload(payload, radix, dictionary) {
  if (!payload || !(radix >= 2 && radix <= 95) || !dictionary || !dictionary.length) return "";
  try {
    return String(payload).replace(/\b[a-zA-Z0-9_$]+\b/g, function (word) {
      var index = unbase(word, radix);
      if (index >= 0 && index < dictionary.length && dictionary[index]) return dictionary[index];
      return word;
    });
  } catch (e) {
    return "";
  }
}

/** Devuelve el texto de TODOS los bloques packer encontrados (sin eval). */
function unpackAll(html) {
  var src = String(html || "");
  var out = [];
  if (!/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e/i.test(src)) return out;
  var patterns = [
    /\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/g,
    /\}\("([\s\S]*?)",(\d+),(\d+),"([\s\S]*?)"\.split\("\|"\)/g,
    /\}\s*\(\s*'([\s\S]*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\s*\.split\(\s*'\|'\s*\)/g,
  ];
  for (var p = 0; p < patterns.length; p++) {
    var re = patterns[p];
    var m;
    while ((m = re.exec(src)) !== null) {
      if (m[0].length > 800000) continue;
      var payload = m[1].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      var unpacked = unpackPayload(payload, parseInt(m[2], 10), m[4].split("|"));
      if (unpacked && out.indexOf(unpacked) === -1) out.push(unpacked);
      if (out.length >= 4) return out;
    }
  }
  return out;
}

/* --------------------------------------------------------------- URL helpers */

function collectMedia(text, base) {
  var found = [];
  var raw = String(text || "").replace(/\\\//g, "/").replace(/&amp;/g, "&");
  var re =
    /(https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4|mkv)(?:\?[^\s"'<>\\]*)?)|(\/[^\s"'<>\\]+?\.(?:m3u8|mp4|mkv)(?:\?[^\s"'<>\\]*)?)/gi;
  var m;
  while ((m = re.exec(raw)) !== null) {
    var url = m[1] || m[2];
    if (!url) continue;
    var abs = core.absoluteUrl(base, url);
    if (abs && found.indexOf(abs) === -1) found.push(abs);
    if (found.length >= 12) break;
  }
  return found;
}

function lookupJsonMedia(text) {
  // `var links = {"hls4":"..."}` / `sources: [{file: "..."}]`
  var out = [];
  var raw = String(text || "").replace(/\\\//g, "/");
  var re = /"(?:file|src|hls\d?|hls|m3u8|url|source)"\s*:\s*"([^"]+\.(?:m3u8|mp4|mkv)[^"]*)"/gi;
  var m;
  while ((m = re.exec(raw)) !== null) {
    if (out.indexOf(m[1]) === -1) out.push(m[1]);
  }
  return out;
}

function headersFor(embedUrl) {
  return {
    "User-Agent": UA,
    Referer: embedUrl,
    Origin: core.originOf(embedUrl),
    Accept: "*/*",
  };
}

/* ------------------------------------------------- embed69 / vidurl (AES) */

/**
 * Recorta el array JS `dataLink` contando corchetes.
 *
 * El sitio lo escribe como `let dataLink = […];`, pero la referencia lo extrae
 * buscando literalmente `dataLink = ` (sin exigir declaración). El regex
 * anterior (`let|var\s+dataLink…`) devolvía null si el HTML venía con
 * `const dataLink`, sin espacios (`dataLink=[…]`) o sin `;` final, que es
 * exactamente cómo lo sirven algunos mirrors del player.
 */
function extractDataLink(html) {
  var text = String(html || "");
  var starts = ["dataLink = ", "dataLink=", "let dataLink", "var dataLink", "const dataLink"];
  var from = -1;
  for (var s = 0; s < starts.length && from === -1; s++) {
    var found = text.indexOf(starts[s]);
    if (found !== -1) from = text.indexOf("[", found);
  }
  if (from === -1) return null;

  var depth = 0;
  var inString = false;
  var quote = "";
  var escaped = false;
  for (var i = from; i < text.length && i < from + 800000; i++) {
    var ch = text.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(from, i + 1));
        } catch (e) {
          return null;
        }
      }
    }
  }
  return null;
}

/** Clave AES: SHA-256(LINK_CHALLENGE + LINK_SALT) o el PoW clásico. */
function deriveKey(html) {
  var text = String(html || "");
  var challenge = text.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/);
  var salt = text.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/);
  if (challenge && salt) {
    return cryptoLib.sha256Bytes(cryptoLib.utf8ToBytes(challenge[1] + salt[1]));
  }
  var powChallenge = text.match(/POW_CHALLENGE\s*=\s*['"]([^'"]+)['"]/);
  var powDifficulty = text.match(/POW_DIFFICULTY\s*=\s*(\d+)/);
  var powSalt = text.match(/POW_SALT\s*=\s*['"]([^'"]+)['"]/);
  if (powChallenge && powDifficulty && powSalt) {
    var zeros = "";
    for (var i = 0; i < parseInt(powDifficulty[1], 10); i++) zeros += "0";
    for (var nonce = 0; nonce < 300000; nonce++) {
      if (cryptoLib.sha256Hex(powChallenge[1] + nonce).indexOf(zeros) === 0) {
        return cryptoLib.sha256Bytes(cryptoLib.utf8ToBytes(powChallenge[1] + nonce + powSalt[1]));
      }
    }
  }
  return null;
}

/** Descifra la lista de embeds de una página vidurl/embed69. */
function parseVidurlPage(html, options) {
  var opts = options || {};
  var dataLink = extractDataLink(html);
  if (!dataLink) return [];
  var key = deriveKey(html);
  if (!key) return [];
  var d = 0;
  var z = 0;
  var out = [];
  for (var f = 0; f < dataLink.length; f++) {
    var entry = dataLink[f];
    if (!entry || typeof entry !== "object") continue;
    var blocks = [entry.sortedEmbeds, entry.embeds, entry.downloadEmbeds];
    for (var l = 0; l < blocks.length; l++) {
      var list = blocks[l];
      if (!list || typeof list.length !== "number") continue;
      for (var e = 0; e < list.length; e++) {
        var embed = list[e];
        if (!embed || typeof embed !== "object" || !embed.link) continue;
        // sortedEmbeds mezcla "video" y "download"; solo el vídeo se reproduce
        // (los servidores de descarga dan 403 al resolver).
        if (embed.type && embed.type !== "video") {
          d += 1;
          continue;
        }
        var plain = cryptoLib.decryptIvPrefixed(embed.link, key);
        if (!plain || !/^https?:\/\//i.test(plain)) {
          z += 1;
          continue;
        }
        out.push({
          link: plain,
          server: String(embed.servername || "").toLowerCase(),
          lang: String(entry.video_language || "").toUpperCase(),
          type: embed.type || "video",
        });
      }
    }
  }
  if (!out.length && (d || z)) {
    core.log("[vidurl] sin links", "descargas:" + d, "indescifrables:" + z);
  }
  return out;
}

/**
 * Página "video" de embed69 (`/video/<imdb>`), que no usa `dataLink`:
 * cada idioma es un `<li class="SLD_X" data-lang="n">` con su bandera
 * `…/lang/LAT.png`, y cada servidor va en un `playServerVast('<url>')` cuyo
 * `data-lang="n"` lo asocia al idioma. Sin este parser, los proveedores que
 * caen en la ruta `/video/` se quedaban sin ninguna fuente.
 *
 *   { language: "LAT", server: "vidhide", url: "https://…" }
 */
function parseVideoPage(html) {
  var text = String(html || "");
  var languages = {};
  var liRe = /<li[^>]*class=["']SLD_[A-Z]["'][^>]*data-lang=["'](\d+)["'][^>]*>\s*<img[^>]*\/lang\/([A-Z]+)\.png/g;
  var m;
  while ((m = liRe.exec(text)) !== null) languages[m[1]] = m[2];

  var out = [];
  var seen = {};
  var playRe = /playServerVast\(\s*['"]([^'"]+)['"]\s*\)[^>]*?data-lang=["'](\d+)["']/g;
  while ((m = playRe.exec(text)) !== null) {
    var url = core.decodeEntities(m[1]).replace(/\\\//g, "/");
    if (!/^https?:\/\//i.test(url) || seen[url]) continue;
    seen[url] = true;
    var host = String(url).replace(/^https?:\/\/([^/]+).*$/i, "$1");
    var server = host;
    if (/vidhide/i.test(host)) server = "vidhide";
    else if (/streamwish|hglink|vibuxer/i.test(host)) server = "streamwish";
    out.push({ language: languages[m[2]] || "LAT", server: server, url: url });
  }
  return out;
}

/**
 * streamwish/vibuxer: el reproductor real vive en vibuxer.com con el último
 * segmento del enlace (así lo hace la implementación de referencia). Sirve para
 * normalizar antes de resolver.
 */
function normalizeStreamwish(url) {
  var text = String(url || "");
  var m = text.match(/^https?:\/\/(?:[a-z0-9-]+\.)*(?:streamwish|hglink|hlswish|strwish|awish|flaswish)\.[a-z]+\/(?:e|f|v)\/([A-Za-z0-9]+)/i);
  if (!m) return url;
  return "https://vibuxer.com/e/" + m[1];
}

function resolveVidurlPage(url, options) {
  var opts = options || {};
  return core
    .request(url, { headers: { "User-Agent": UA, Referer: core.originOf(url) + "/" }, timeout: 15000 })
    .then(function (res) {
      if (!res.ok || !res.text) return [];
      // Página con dataLink (formato clásico) o video-page (SLD_/playServerVast).
      var embeds = res.text.indexOf("dataLink") !== -1 ? parseVidurlPage(res.text) : [];
      if (!embeds.length) {
        var videoEmbeds = parseVideoPage(res.text);
        embeds = videoEmbeds.map(function (e) {
          return { link: normalizeStreamwish(e.url), lang: e.language, server: e.server };
        });
      }
      if (!embeds.length) return [];
      var links = [];
      for (var i = 0; i < embeds.length && links.length < 8; i++) {
        if (links.indexOf(embeds[i].link) === -1) links.push(embeds[i].link);
      }
      return resolveEmbedList(links, {
        concurrency: opts.concurrency || 4,
        budgetMs: opts.budgetMs || 18000,
      });
    })
    .catch(function () {
      return [];
    });
}

/* ------------------------------------------------------------------ resolvers */

function resolveVidhide(embedUrl) {
  return core.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var blocks = unpackAll(res.text);
    var candidates = [];
    for (var i = 0; i < blocks.length; i++) {
      var linksMatch = blocks[i].match(/var\s+links\s*=\s*(\{[\s\S]*?\});/);
      if (linksMatch) {
        try {
          var links = JSON.parse(linksMatch[1]);
          candidates.push(links.hls4, links.hls2, links.hls3, links.hls, links.mp4);
        } catch (e) {}
      }
      candidates = candidates.concat(collectMedia(blocks[i], embedUrl));
    }
    candidates = candidates.concat(collectMedia(res.text, embedUrl));
    candidates = candidates.filter(Boolean);
    var best = pickBest(candidates);
    if (!best) return null;
    return {
      url: core.absoluteUrl(embedUrl, best),
      quality: core.qualityFromUrl(best),
      headers: { "User-Agent": UA, Referer: embedUrl, Origin: core.originOf(embedUrl) },
      server: "VidHide",
    };
  });
}

/** Los CDN de vimeos/vimeus rechazan el Referer (403): solo User-Agent. */
var NO_REFERER = { "User-Agent": UA };

/** Extrae el stream del HTML de vimeos (grant nuevo o m3u8 clásico). */
function vimeosFromHtml(html, baseUrl) {
  var grant = readGrant(html);
  if (grant) return videoAppStream(baseUrl, grant.url, grant.credential);
  var blocks = unpackAll(html);
  var candidates = [];
  for (var i = 0; i < blocks.length; i++) candidates = candidates.concat(collectMedia(blocks[i], baseUrl));
  candidates = candidates.concat(lookupJsonMedia(html)).concat(collectMedia(html, baseUrl));
  var best = pickBest(candidates.filter(Boolean));
  if (!best) return null;
  return videoAppStream(baseUrl, best, null);
}

function resolveVimeos(embedUrl) {
  return core.request(embedUrl, { headers: { "User-Agent": UA }, timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var direct = vimeosFromHtml(res.text, embedUrl);
    if (direct) return direct;
    // Página con el formulario #playback: hay que enviarlo por POST.
    var posted = submitPlaybackForm(res.text, embedUrl);
    if (!posted) return null;
    return posted.then(function (r2) {
      if (!r2 || !r2.ok || !r2.text) return null;
      return vimeosFromHtml(r2.text, embedUrl);
    });
  });
}

/**
 * vimeus.com sirve un `<script type="text/json" id="data">` con la lista de
 * embeds internos (vidhide, streamwish/vibuxer…). Antes se ignoraba y el
 * provider no reconocía este host, que es el que usan Cuevana/LaMovie.
 */
function resolveVimeusPayload(embedUrl) {
  return core.request(embedUrl, { headers: { "User-Agent": UA }, timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var m = res.text.match(
      /<script[^>]*type=["']text\/json["'][^>]*id=["']data["'][^>]*>([\s\S]*?)<\/script>/i
    );
    if (!m) return null;
    var payload = null;
    try {
      payload = JSON.parse(m[1]);
    } catch (e) {
      return null;
    }
    var list = (payload && payload.embeds) || [];
    var inner = [];
    for (var i = 0; i < list.length && inner.length < 4; i++) {
      var url = String((list[i] && list[i].url) || "");
      if (!/^https?:\/\//i.test(url)) continue;
      if (/vimeus/i.test(url)) continue;
      if (inner.indexOf(url) === -1) inner.push(url);
    }
    if (!inner.length) return null;
    return resolveEmbedList(inner, { concurrency: 2, budgetMs: 14000 }).then(function (resolved) {
      var first = (resolved || [])[0];
      if (!first) return null;
      return {
        url: first.url,
        quality: first.quality || core.qualityFromUrl(first.url),
        headers: joinHeaders(NO_REFERER, first.url),
        server: first.server || "Vimeus",
      };
    });
  });
}

/**
 * UnLimPlay (unlimplay.com) — el reproductor que CineHax usa como ÚNICO
 * player desde finales de 2025.
 *
 * Su iframe `/f/embed/movie/<tmdb>` no trae el .m3u8 en el HTML: pinta
 * "Espere, cargando lista de servidores…" y luego inyecta una lista de
 * servidores (MediaFire, VidHide, Vimeos, StreamWish…). Lo que sí es estable
 * es que cada servidor de la lista es un embed de un host que ya sabemos
 * resolver, así que se intentan dos caminos:
 *
 *   1. El HTML ya trae URLs de hosts conocidos (o un JSON `sources`).
 *   2. La lista llega de `/api/v1/<movie|tv>/<id>` (público para la app;
 *      con clave para terceros) → se resuelven sus `url` con la cadena normal.
 *
 * Nunca lanza: si no hay forma, devuelve null y el provider sigue con el resto.
 */
function resolveUnlimplay(embedUrl) {
  var noRef = { "User-Agent": UA };
  return core.request(embedUrl, { headers: noRef, timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var html = res.text;

    // Camino 1: el HTML ya publica el HLS o una lista de embeds.
    var direct = pickBest(collectMedia(html, embedUrl).concat(lookupJsonMedia(html)));
    if (direct && !/unlimplay\.com/i.test(direct)) {
      return {
        url: core.absoluteUrl(embedUrl, direct),
        quality: core.qualityFromUrl(direct),
        headers: { "User-Agent": UA, Referer: embedUrl },
        server: "UnLimPlay",
      };
    }

    var known = [];
    var urlRe = /https?:\/\/(?:[a-z0-9-]+\.)*(?:vimeos|vimeus|vidhide|minochinos|streamwish|hglink|hlswish|embedwish|filemoon|voe|streamtape|goodstream|vidara|vibuxer)\.[a-z]+[^\s"'\\)<]*/gi;
    var m;
    while ((m = urlRe.exec(html)) !== null) {
      var found = m[0].replace(/\\\//g, "/").replace(/[",]+$/, "");
      if (known.indexOf(found) === -1) known.push(found);
    }

    // Camino 2: pedir la lista a la API del propio player.
    var api = unlimplayApiFor(embedUrl);
    var fromApi = api
      ? core
          .requestJson(api, { timeout: 9000, retries: 0, headers: { Accept: "application/json", "User-Agent": UA } })
          .then(function (data) {
            var out = [];
            var list = (data && data.sources) || [];
            for (var i = 0; i < list.length; i++) {
              var item = list[i] || {};
              if (item.url && /^https?:\/\//i.test(item.url) && out.indexOf(item.url) === -1) out.push(item.url);
            }
            return out;
          })
          .catch(function () {
            return [];
          })
      : Promise.resolve([]);

    return fromApi.then(function (apiLinks) {
      var links = known.slice(0, 6);
      for (var i = 0; i < apiLinks.length && links.length < 8; i++) {
        if (links.indexOf(apiLinks[i]) === -1) links.push(apiLinks[i]);
      }
      if (!links.length) return null;
      return resolveEmbedList(links, { concurrency: 3, budgetMs: 16000 }).then(function (resolved) {
        var first = (resolved || [])[0];
        if (!first) return null;
        return {
          url: first.url,
          quality: first.quality || core.qualityFromUrl(first.url),
          headers: first.headers || { "User-Agent": UA },
          server: first.server || "UnLimPlay",
        };
      });
    });
  });
}

/** `/f/embed/movie/550` o `/f/embed/tv/1399/1/1` -> endpoint JSON de la API. */
function unlimplayApiFor(embedUrl) {
  var m = String(embedUrl || "").match(
    /unlimplay\.[a-z]+\/(?:f\/)?embed\/(movie|tv|anime|novel|wwe)\/([^/?#]+)(?:\/(\d+)\/(\d+))?/i
  );
  if (!m) return "";
  return "https://unlimplay.com/api/v1/" + m[1].toLowerCase() + "/" + m[2] + (m[3] && m[4] ? "/" + m[3] + "/" + m[4] : "");
}

/**
 * videoapp.mov (el player que usan PelisJuanita/LaMovie) no publica el m3u8:
 * devuelve un HTML con un iframe a vimeos.net, y vimeos puede responder con un
 * intersticial `#playback` que hay que enviar por POST para obtener el player.
 *
 * Dos modos de reproducción conviven:
 *   · antiguo: el HTML trae el .m3u8 (o un packer con él);
 *   · nuevo: el HTML trae `{"credential":"<sha256>","url":"….m3u8"}` y el CDN
 *     exige la cabecera `X-XVS-Playback: <credential>`.
 */
function resolveVideoApp(embedUrl) {
  var noRef = { "User-Agent": UA };
  return core.request(embedUrl, { headers: noRef, timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;

    // A veces el propio player ya sirve el m3u8.
    var direct = pickBest(collectMedia(res.text, embedUrl).concat(lookupJsonMedia(res.text)));
    if (direct) return videoAppStream(embedUrl, direct, null);

    // Modo directo: player.php?server=videoapp sirve el intersticial #playback
    // en la propia página, sin iframe intermedio (comprobado en cuevanas3.pro).
    if (/id=["']playback["']/i.test(res.text)) return finishVideoApp(res.text, embedUrl);

    var iframe = res.text.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (!iframe) {
      // Sin iframe pero con un grant/JSON de vídeo: servirlo igual.
      var grant0 = readGrant(res.text);
      if (grant0) return videoAppStream(embedUrl, grant0.url, grant0.credential);
      return null;
    }
    var innerUrl = core.absoluteUrl(embedUrl, core.decodeEntities(iframe[1]));
    if (!innerUrl) return null;

    var origin = "";
    try {
      origin = embedUrl.replace(/^(https?:\/\/[^/]+).*$/i, "$1") + "/";
    } catch (e) {
      origin = "";
    }

    return core
      .request(innerUrl, { headers: { "User-Agent": UA, Referer: origin }, timeout: 14000 })
      .then(function (inner) {
        if (!inner.ok || !inner.text) return null;
        return finishVideoApp(inner.text, innerUrl);
      });
  });
}

/** Grant, intersticial o m3u8 dentro de un HTML que YA está en la mano. */
function finishVideoApp(html, baseUrl) {
  var grant = readGrant(html);
  if (grant) return videoAppStream(baseUrl, grant.url, grant.credential);

  var posted = submitPlaybackForm(html, baseUrl);
  if (posted) {
    return posted.then(function (r3) {
      if (!r3 || !r3.ok || !r3.text) return null;
      var g2 = readGrant(r3.text);
      if (g2) return videoAppStream(baseUrl, g2.url, g2.credential);
      var media = pickBest(collectMedia(r3.text, baseUrl).concat(lookupJsonMedia(r3.text)));
      return media ? videoAppStream(baseUrl, media, null) : null;
    });
  }

  var media2 = pickBest(collectMedia(html, baseUrl).concat(lookupJsonMedia(html)));
  return media2 ? videoAppStream(baseUrl, media2, null) : null;
}

/**
 * Envía el formulario intersticial `#playback` de vimeos (y similares) y
 * devuelve el HTML resultante. Sin este POST el HTML sólo trae el formulario y
 * nunca aparece el .m3u8.
 */
function submitPlaybackForm(html, pageUrl) {
  var form = String(html || "").match(/<form[^>]*id=["']playback["'][^>]*>([\s\S]*?)<\/form>/i);
  if (!form) return null;
  var action = (form[0].match(/action=["']([^"']+)["']/i) || [])[1] || pageUrl;
  var pairs = [];
  var inputRe = /<input\b[^>]*>/gi;
  var input;
  while ((input = inputRe.exec(form[1])) !== null) {
    var name = (input[0].match(/name=["']([^"']*)["']/i) || [])[1];
    if (!name) continue;
    var value = (input[0].match(/value=["']([^"']*)["']/i) || [])[1] || "";
    pairs.push(encodeURIComponent(name) + "=" + encodeURIComponent(core.decodeEntities(value)));
  }
  var origin = "";
  try {
    origin = pageUrl.replace(/^(https?:\/\/[^/]+).*$/i, "$1");
  } catch (e) {
    origin = "";
  }
  return core.request(core.absoluteUrl(pageUrl, core.decodeEntities(action)), {
    method: "POST",
    headers: {
      "User-Agent": UA,
      Referer: pageUrl,
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: pairs.join("&"),
    timeout: 14000,
    retries: 0,
  });
}

/** `{"credential":"<hex64>","url":" ….m3u8"}` del vimeos nuevo. */
function readGrant(html) {
  var text = String(html || "");
  var credential = (text.match(/"credential"\s*:\s*"([0-9a-f]{64})"/i) || [])[1];
  var url = (text.match(/"url"\s*:\s*"([^"]+\.m3u8[^"]*)"/i) || [])[1];
  if (!url) return null;
  return { credential: credential || null, url: core.decodeEntities(url).replace(/\\\//g, "/") };
}

/**
 * El host del grant es SAGRADO: se usa tal cual.
 *
 * Comprobado contra el CDN real (2026-12, mismo grant, mismas cabeceras
 * `X-XVS-Playback` + `User-Agent`, sólo cambia el host):
 *
 *   grant  https://s10.vimeos.net/hls2/…/master.m3u8  -> 200 · #EXTM3U
 *   grant  https://vimeos.zip/hls2/…/master.m3u8      -> 200 · #EXTM3U
 *   el mismo path en https://vimeos.net/…             -> 403 nginx
 *
 * Antes esta función reescribía el host a `vimeos.net` (y, si la URL traía
 * `?srv=sN`, a `sN.vimeos.net`). Ambas cosas rompían la reproducción:
 *   · `srv=direct` no es un shard, así que `s10.vimeos.net` acababa en
 *     `vimeos.net`, que no sirve el medio -> 403 en TODOS los streams;
 *   · en series el grant venía en `vimeos.zip` con `srv=s11`, y el shard
 *     `s11.vimeos.net` ni siquiera responde (ECONNREFUSED) mientras que el
 *     host del grant sí daba 200.
 *
 * `srv` es metadato del emisor, no una instrucción de host. Se conserva la
 * función (y su export) para no cambiar la API interna, pero es identidad.
 */
function normalizeVimeosHost(url) {
  var u = String(url || "").trim();
  // Protocolo relativo (`//host/…`) -> https absoluto.
  if (/^\/\//.test(u)) return "https:" + u;
  return u;
}

function videoAppStream(baseUrl, mediaUrl, credential) {
  var url = normalizeVimeosHost(core.absoluteUrl(baseUrl, mediaUrl));
  var headers = { "User-Agent": UA };
  if (credential) headers["X-XVS-Playback"] = credential;
  return {
    url: url,
    quality: core.qualityFromUrl(url),
    headers: headers,
    server: "Vimeos",
  };
}

/** Une cabeceras sin Referer/Origin: `base` manda y nunca se filtra el referer. */
function joinHeaders(base, unusedUrl) {
  var out = {};
  for (var key in base) {
    if (Object.prototype.hasOwnProperty.call(base, key)) {
      if (/^referer$|^origin$/i.test(key)) continue;
      out[key] = base[key];
    }
  }
  return out;
}

function resolvePacked(embedUrl, label) {
  return core.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var blocks = unpackAll(res.text);
    var candidates = [];
    for (var i = 0; i < blocks.length; i++) {
      candidates = candidates.concat(lookupJsonMedia(blocks[i])).concat(collectMedia(blocks[i], embedUrl));
    }
    candidates = candidates.concat(lookupJsonMedia(res.text)).concat(collectMedia(res.text, embedUrl));
    var best = pickBest(candidates.filter(Boolean));
    if (!best) return null;
    var packedUrl = core.absoluteUrl(embedUrl, best);
    return {
      url: packedUrl,
      quality: core.qualityFromUrl(packedUrl),
      // El CDN de streamwish/filemoon/vidhide exige el Referer del embed.
      headers: playbackHeaders(packedUrl, null, { referer: embedUrl }),
      server: label || serverLabel(embedUrl),
    };
  });
}

function resolveNetu(embedUrl) {
  return core.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var text = res.text.replace(/\\\//g, "/");
    var m =
      text.match(/src\s*:\s*['"]([^'"]*\.m3u8[^'"]*)['"]/i) ||
      text.match(/hls\s*:\s*['"]([^'"]*\.m3u8[^'"]*)['"]/i) ||
      text.match(/['"](\/\/[^'"]*\.m3u8[^'"]*)['"]/i);
    if (!m) {
      var media = collectMedia(text, embedUrl);
      if (!media.length) return null;
      return {
        url: media[0],
        quality: core.qualityFromUrl(media[0]),
        headers: playbackHeaders(media[0], null, { referer: embedUrl }),
        server: "Netu",
      };
    }
    var url = m[1].indexOf("//") === 0 ? "https:" + m[1] : core.absoluteUrl(embedUrl, m[1]);
    return {
      url: url,
      quality: core.qualityFromUrl(url),
      headers: playbackHeaders(url, null, { referer: embedUrl }),
      server: "Netu",
    };
  });
}

function resolveVoe(embedUrl) {
  return core
    .request(embedUrl, { headers: headersFor(embedUrl), timeout: 14000 })
    .then(function (res) {
      if (!res.ok || !res.text) return null;
      var text = res.text.replace(/\\\//g, "/");
      var redirect = text.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/i);
      if (redirect && redirect[1] !== embedUrl) {
        return core.request(redirect[1], { headers: headersFor(embedUrl), timeout: 14000 }).then(function (second) {
          if (!second.ok || !second.text) return null;
          return pickVoeUrl(second.text.replace(/\\\//g, "/"), redirect[1]);
        });
      }
      return pickVoeUrl(text, embedUrl);
    })
    .catch(function () {
      return null;
    });
}

function pickVoeUrl(text, base) {
  var m =
    text.match(/["'](?:file|hls|source|src)["']\s*:\s*["']([^"']*\.m3u8[^"']*)["']/i) ||
    text.match(/["'](\/\/[^"']*\.m3u8[^"']*)["']/i);
  var url = m ? m[1] : null;
  if (!url) {
    var media = collectMedia(text, base);
    if (!media.length) return null;
    url = media[0];
  }
  if (url.indexOf("//") === 0) url = "https:" + url;
  else url = core.absoluteUrl(base, url);
  return {
    url: url,
    quality: core.qualityFromUrl(url),
    headers: { "User-Agent": UA, Referer: "https://voe.sx/" },
    server: "VOE",
  };
}

function resolveGeneric(embedUrl, depth) {

  var level = depth === undefined ? 1 : depth;
  return core.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var html = res.text;
    var direct = pickBest(collectMedia(html, embedUrl).concat(lookupJsonMedia(html)));
    if (direct) {
      var directUrl = core.absoluteUrl(embedUrl, direct);
      return {
        url: directUrl,
        quality: core.qualityFromUrl(directUrl),
        headers: playbackHeaders(directUrl, null, { referer: embedUrl }),
        server: serverLabel(embedUrl),
      };
    }
    if (level > 0) {
      var blocks = unpackAll(html);
      for (var i = 0; i < blocks.length; i++) {
        var packed = pickBest(collectMedia(blocks[i], embedUrl));
        if (packed) {
          var packedUrl = core.absoluteUrl(embedUrl, packed);
          return {
            url: packedUrl,
            quality: core.qualityFromUrl(packedUrl),
            headers: playbackHeaders(packedUrl, null, { referer: embedUrl }),
            server: serverLabel(embedUrl),
          };
        }
      }
      if (html.indexOf("dataLink") !== -1) {
        var decrypted = parseVidurlPage(html);
        if (decrypted.length) {
          var embedLinks = decrypted.map(function (item) {
            return item.link;
          });
          return resolveEmbedList(embedLinks, { concurrency: 3, budgetMs: 16000 }).then(function (list) {
            return list && list.length ? list[0] : null;
          });
        }
      }
      // embed69 /vidurl sirven dos formatos: `dataLink` cifrado (arriba) y la
      // "video page" (`/video/<imdb>`) con `playServerVast('<url>')` por
      // servidor. Sin esta rama, FlixLatam (cuyo único reproductor es Embed69)
      // devolvía 0 streams aunque la página se descargara bien.
      if (/playServerVast|SLD_[A-Z]/.test(html)) {
        var videoEmbeds = parseVideoPage(html);
        if (videoEmbeds.length) {
          var videoLinks = videoEmbeds.map(function (item) {
            return normalizeStreamwish(item.url);
          });
          return resolveEmbedList(videoLinks, { concurrency: 3, budgetMs: 16000 }).then(function (list) {
            return list && list.length ? list[0] : null;
          });
        }
      }
      var iframe = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
      if (iframe) {
        var nested = core.absoluteUrl(embedUrl, iframe[1]);
        if (nested && nested !== embedUrl) return resolveGeneric(nested, level - 1);
      }
    }
    return null;
  });
}

/* ------------------------------------------------------------------ pipeline */

function pickBest(list) {
  var urls = (list || []).filter(function (u) {
    return u && typeof u === "string" && /^https?:\/\//i.test(u);
  });
  if (!urls.length) return null;
  var ranked = urls.slice().sort(function (a, b) {
    var score = function (u) {
      var s = 0;
      if (/\.m3u8/i.test(u)) s += 100;
      if (/master|playlist|\/hls\//i.test(u)) s += 10;
      if (/(^|\D)(2160|1080)p?/i.test(u)) s += 8;
      if (/\.(mp4|mkv)/i.test(u)) s += 3;
      return s;
    };
    return score(b) - score(a);
  });
  return ranked[0];
}

/**
 * `pickBest` gana el master HLS, pero estos CDN sirven el manifiesto sin
 * extensión (`/hls2/…/index-v1-a1.m3u8` no siempre aparece): si la URL tiene
 * pinta de playlist no se degrada a `mp4`, o Nuvio pide un MP4 y el CDN
 * responde 403/404 al reproductor.
 */
function looksLikeHls(url) {
  var u = String(url || "");
  return (
    /\.m3u8(\?|$)/i.test(u) ||
    /\/(?:hls|hls2|hls3|playlist|master)(?:\/|\?|$)/i.test(u) ||
    /(?:^|[?&])(?:type|format|ext)=m3u8(?:&|$)/i.test(u) ||
    /index-v1-a1/i.test(u)
  );
}

function detectResolver(url) {
  var u = String(url || "");
  // player.php?server=… de Cuevana: el host visible es el del sitio, así que
  // hay que mirar el parámetro `server=` para saber qué resolver.
  var serverParam = (u.match(/[?&]server=([^&]+)/i) || [])[1] || "";
  if (/^videoapp/i.test(serverParam)) return resolveVideoApp;
  if (/^vimeos/i.test(serverParam)) return resolveVimeos;
  // videoapp.mov es el player-envoltorio de PelisJuanita/LaMovie.
  if (/videoapp\.(mov|zip|com\/e)/i.test(u)) return resolveVideoApp;
  // UnLimPlay: player-envoltorio de CineHax (su único reproductor).
  if (/unlimplay/i.test(u)) return resolveUnlimplay;
  // vimeus (host vivo) antes que vimeos: son dominios distintos.
  if (/vimeus/i.test(u)) return resolveVimeusPayload;
  if (/vimeos/i.test(u)) return resolveVimeos;
  if (/vidhide|minochinos|dintezuvio|dramiyos|hidephp|vhide/i.test(u)) return resolveVidhide;
  if (/waaw|netu/i.test(u)) return resolveNetu;
  if (/voe/i.test(u)) return resolveVoe;
  if (/filemoon|streamwish|hlswish|strwish|filelions|lulustream|luluvdo|vibuxer|byse|vidara|ghbrisk/i.test(u)) {
    return function (embed) {
      return resolvePacked(embed, serverLabel(embed));
    };
  }
  return function (embed) {
    return resolveGeneric(embed, 1);
  };
}

function resolveOne(embedUrl) {
  if (!embedUrl) return Promise.resolve(null);
  var resolver = detectResolver(embedUrl);
  return core
    .withTimeout(resolver(embedUrl), 16000, null)
    .then(function (result) {
      if (!result || !result.url) return null;
      if (!/^https?:\/\//i.test(result.url)) return null;
      // Paso final: la URL del CDN manda. Un resolver que se equivoque de
      // Referer (de más o de menos) daría 403 al reproducir, no al buscar.
      result.headers = playbackHeaders(result.url, result.headers);
      return result;
    })
    .catch(function () {
      return null;
    });
}

/** Resuelve N embeds con concurrencia limitada y presupuesto total de tiempo. */
function resolveEmbedList(embedUrls, options) {
  var opts = options || {};
  var limit = opts.concurrency || 4;
  var budget = opts.budgetMs || 20000;
  var pending = (embedUrls || []).slice(0, opts.max || 8);
  var results = [];

  return new Promise(function (resolve) {
    var finished = false;
    var timer = setTimeout(function () {
      if (finished) return;
      finished = true;
      resolve(results);
    }, budget);

    function done() {
      if (finished) return;
      if (!pending.length && !active) {
        finished = true;
        clearTimeout(timer);
        resolve(results);
      }
    }

    var active = 0;
    function launch() {
      if (finished) return;
      while (active < limit && pending.length) {
        var url = pending.shift();
        active += 1;
        resolveOne(url).then(function (result) {
          if (result && !finished) results.push(result);
          active -= 1;
          launch();
          done();
        });
      }
      done();
    }

    launch();
  });
}

module.exports = {
  playbackHeaders: playbackHeaders,
  rejectsReferer: rejectsReferer,
  needsReferer: needsReferer,
  unpackAll: unpackAll,
  collectMedia: collectMedia,
  serverLabel: serverLabel,
  pickBest: pickBest,
  resolveVidhide: resolveVidhide,
  resolveVimeos: resolveVimeos,
  resolveVimeus: resolveVimeusPayload,
  resolveVideoApp: resolveVideoApp,
  resolveUnlimplay: resolveUnlimplay,
  unlimplayApiFor: unlimplayApiFor,
  resolveNetu: resolveNetu,
  resolveVoe: resolveVoe,
  resolvePacked: resolvePacked,
  resolveGeneric: resolveGeneric,
  resolveVidurlPage: resolveVidurlPage,
  parseVidurlPage: parseVidurlPage,
  extractDataLink: extractDataLink,
  parseVideoPage: parseVideoPage,
  normalizeStreamwish: normalizeStreamwish,
  normalizeVimeosHost: normalizeVimeosHost,
  deriveKey: deriveKey,
  resolveOne: resolveOne,
  resolveEmbedList: resolveEmbedList,
  looksLikeHls: looksLikeHls,
};
