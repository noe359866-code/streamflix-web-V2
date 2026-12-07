/**
 * resolvers.js — convierte páginas de reproductores (iframes) en HLS jugable.
 *
 * Cadenas cubiertas, en orden de preferencia:
 *   vidhide / minochinos / dintezuvio · packer P.A.C.K.E.R. -> links.hls4|hls2
 *   vimeos.net                          · packer -> master .m3u8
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

var HOST_LABELS = [
  [/vimeos/i, "Vimeos"],
  [/mokame|mokahy/i, "Moka"],
  [/vidhide|minochinos|dintezuvio|dramiyos|vhide|hidephp/i, "VidHide"],
  [/streamwish|hlswish|strwish|hglink|ghbrisk|ghbrisk|swish/i, "StreamWish"],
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

function extractDataLink(html) {
  var text = String(html || "");
  var m = text.match(/let\s+dataLink\s*=\s*(\[[\s\S]*?\]);/) || text.match(/var\s+dataLink\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (e) {
    return null;
  }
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
function parseVidurlPage(html) {
  var dataLink = extractDataLink(html);
  if (!dataLink) return [];
  var key = deriveKey(html);
  if (!key) return [];
  var out = [];
  for (var f = 0; f < dataLink.length; f++) {
    var entry = dataLink[f] || {};
    var lists = [entry.sortedEmbeds || [], entry.embeds || [], entry.downloadEmbeds || []];
    for (var l = 0; l < lists.length; l++) {
      var list = lists[l];
      for (var e = 0; e < list.length; e++) {
        var embed = list[e] || {};
        if (!embed.link) continue;
        var plain = cryptoLib.decryptIvPrefixed(embed.link, key);
        if (!plain || !/^https?:\/\//i.test(plain)) continue;
        out.push({
          link: plain,
          server: String(embed.servername || "").toLowerCase(),
          lang: String(entry.video_language || "").toUpperCase(),
        });
      }
    }
  }
  return out;
}

/** Pide la página del player y resuelve sus embeds cifrados. */
function resolveVidurlPage(url, options) {
  var opts = options || {};
  return core
    .request(url, { headers: { "User-Agent": UA, Referer: core.originOf(url) + "/" }, timeout: 15000 })
    .then(function (res) {
      if (!res.ok || !res.text || res.text.indexOf("dataLink") === -1) return [];
      var embeds = parseVidurlPage(res.text);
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

function resolveVimeos(embedUrl) {
  return core.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14000 }).then(function (res) {
    if (!res.ok || !res.text) return null;
    var blocks = unpackAll(res.text);
    var candidates = [];
    for (var i = 0; i < blocks.length; i++) candidates = candidates.concat(collectMedia(blocks[i], embedUrl));
    candidates = candidates.concat(lookupJsonMedia(res.text)).concat(collectMedia(res.text, embedUrl));
    var best = pickBest(candidates.filter(Boolean));
    if (!best) return null;
    return {
      url: core.absoluteUrl(embedUrl, best),
      quality: core.qualityFromUrl(best),
      headers: { "User-Agent": UA, Referer: "https://vimeos.net/" },
      server: "Vimeos",
    };
  });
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
    return {
      url: core.absoluteUrl(embedUrl, best),
      quality: core.qualityFromUrl(best),
      headers: { "User-Agent": UA, Referer: embedUrl },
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
        headers: { "User-Agent": UA, Referer: embedUrl },
        server: "Netu",
      };
    }
    var url = m[1].indexOf("//") === 0 ? "https:" + m[1] : core.absoluteUrl(embedUrl, m[1]);
    return {
      url: url,
      quality: core.qualityFromUrl(url),
      headers: { "User-Agent": UA, Referer: embedUrl },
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
      return {
        url: core.absoluteUrl(embedUrl, direct),
        quality: core.qualityFromUrl(direct),
        headers: { "User-Agent": UA, Referer: embedUrl },
        server: serverLabel(embedUrl),
      };
    }
    if (level > 0) {
      var blocks = unpackAll(html);
      for (var i = 0; i < blocks.length; i++) {
        var packed = pickBest(collectMedia(blocks[i], embedUrl));
        if (packed) {
          return {
            url: core.absoluteUrl(embedUrl, packed),
            quality: core.qualityFromUrl(packed),
            headers: { "User-Agent": UA, Referer: embedUrl },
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

function detectResolver(url) {
  var u = String(url || "");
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
  unpackAll: unpackAll,
  collectMedia: collectMedia,
  serverLabel: serverLabel,
  pickBest: pickBest,
  resolveVidhide: resolveVidhide,
  resolveVimeos: resolveVimeos,
  resolveNetu: resolveNetu,
  resolveVoe: resolveVoe,
  resolvePacked: resolvePacked,
  resolveGeneric: resolveGeneric,
  resolveVidurlPage: resolveVidurlPage,
  parseVidurlPage: parseVidurlPage,
  extractDataLink: extractDataLink,
  deriveKey: deriveKey,
  resolveOne: resolveOne,
  resolveEmbedList: resolveEmbedList,
};
