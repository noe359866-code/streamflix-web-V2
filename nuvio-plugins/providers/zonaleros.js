/* zonaleros — plugin de Nuvio. Generado por build.js, no editar a mano. */
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// lib/core.js
var require_core = __commonJS({
  "lib/core.js"(exports2, module2) {
    var FALLBACK_TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";
    function tmdbKey() {
      var injected = typeof TMDB_API_KEY === "string" ? TMDB_API_KEY : "";
      return injected || FALLBACK_TMDB_API_KEY;
    }
    var TMDB_BASE = "https://api.themoviedb.org/3";
    var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    var DEFAULT_TIMEOUT = 15e3;
    function log() {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) parts.push(String(arguments[i]));
      try {
        console.log(parts.join(" "));
      } catch (e) {
      }
    }
    function sleep(ms) {
      return new Promise(function(resolve) {
        try {
          setTimeout(resolve, ms);
        } catch (e) {
          resolve();
        }
      });
    }
    function withTimeout(promise, ms, fallback) {
      if (typeof setTimeout === "undefined") return promise;
      return new Promise(function(resolve, reject) {
        var settled = false;
        var timer = setTimeout(function() {
          if (settled) return;
          settled = true;
          resolve(fallback === void 0 ? null : fallback);
        }, ms);
        promise.then(
          function(value) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
          },
          function(err) {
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
    var LANG_ORDER = { LAT: 0, LATINO: 0, ESP: 1, CASTELLANO: 1, SUB: 2, VOSE: 2, ENG: 3 };
    function langRank(lang) {
      var key = String(lang || "").toUpperCase();
      return Object.prototype.hasOwnProperty.call(LANG_ORDER, key) ? LANG_ORDER[key] : 9;
    }
    function sortByLang(list) {
      return (list || []).slice().sort(function(a, b) {
        var ra = langRank(a && (a.lang || a.language));
        var rb = langRank(b && (b.lang || b.language));
        return ra === rb ? 0 : ra < rb ? -1 : 1;
      });
    }
    function deadline(ms) {
      var started = Date.now();
      var total = ms === void 0 || ms === null ? 9e3 : Math.max(0, Number(ms) || 0);
      return {
        left: function() {
          return Math.max(0, total - (Date.now() - started));
        },
        expired: function() {
          return Date.now() - started >= total;
        },
        guard: function(promise, fallback) {
          var left = this.left();
          if (left <= 0) return Promise.resolve(fallback);
          return withTimeout(promise, left, fallback);
        }
      };
    }
    function request(url, opts) {
      var o = opts || {};
      var headers = merge(
        {
          "User-Agent": UA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "es-MX,es;q=0.9,en;q=0.6",
          "Upgrade-Insecure-Requests": "1"
        },
        o.headers
      );
      var init = { method: o.method || "GET", headers, redirect: "follow" };
      if (o.body !== void 0 && o.body !== null) init.body = o.body;
      var retries = o.retries === void 0 ? 1 : o.retries;
      var timeout = o.timeout || DEFAULT_TIMEOUT;
      var attempt = 0;
      function once() {
        attempt += 1;
        var job = fetch(url, init).then(function(res) {
          return res.text().then(function(text) {
            return {
              ok: !!(res && res.ok !== false && (!res.status || res.status >= 200 && res.status < 400)),
              status: res ? res.status : 0,
              url: res && res.url || url,
              text: text || "",
              headers: res && res.headers && res.headers.get ? res.headers : null
            };
          });
        });
        var failed = function() {
          return { ok: false, status: 0, url, text: "", headers: null };
        };
        var retryOrFail = function() {
          if (attempt <= retries) return sleep(350 * attempt).then(once);
          return failed();
        };
        return withTimeout(
          job.catch(function() {
            return null;
          }),
          timeout,
          null
        ).then(function(res) {
          return res || retryOrFail();
        });
      }
      return once().catch(function(err) {
        if (attempt <= retries) return sleep(350 * attempt).then(once);
        log("[http] error", url, err && err.message);
        return { ok: false, status: 0, url, text: "", headers: null };
      });
    }
    function requestJson(url, opts) {
      return request(url, opts).then(function(res) {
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
      return String(value || "").replace(/&#x([0-9a-f]+);/gi, function(m, hex) {
        return String.fromCharCode(parseInt(hex, 16));
      }).replace(/&#(\d+);/g, function(m, dec) {
        return String.fromCharCode(parseInt(dec, 10));
      }).replace(/&quot;/g, '"').replace(/&#0*39;/g, "'").replace(/&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    }
    function stripTags(value) {
      return decodeEntities(String(value || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    }
    function normalize(value) {
      return String(value || "").toLowerCase().replace(/[\u00e1\u00e0\u00e4\u00e2\u00e3]/g, "a").replace(/[\u00e9\u00e8\u00eb\u00ea]/g, "e").replace(/[\u00ed\u00ec\u00ef\u00ee]/g, "i").replace(/[\u00f3\u00f2\u00f6\u00f4]/g, "o").replace(/[\u00fa\u00f9\u00fc\u00fb]/g, "u").replace(/\u00f1/g, "n").replace(/\u00e7/g, "c").replace(/[^a-z0-9]+/g, " ").trim();
    }
    function yearOf(value) {
      var m = String(value || "").match(/(19|20)\d{2}/);
      return m ? parseInt(m[0], 10) : 0;
    }
    function cleanTitle(value) {
      return stripTags(value).replace(/^ver\s+/i, "").replace(/\s+online$/i, "").replace(/\s+en\s+hd$/i, "").replace(/\s+completa$/i, "").trim();
    }
    function metaContent(html, property) {
      var re = new RegExp(
        `<meta[^>]+(?:property|name)=["']` + property + `["'][^>]*content=["']([^"']*)["']`,
        "i"
      );
      var m = String(html || "").match(re);
      if (m) return decodeEntities(m[1]);
      var re2 = new RegExp(
        `<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']` + property + `["']`,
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
      if (best && bestScore >= (minScore === void 0 ? 40 : minScore)) return best;
      return null;
    }
    var TMDB_CACHE = {};
    var TMDB_CACHE_MAX = 40;
    var TMDB_CACHE_TTL = 30 * 60 * 1e3;
    function tmdbInfo(tmdbId, mediaType) {
      var kind = mediaType === "tv" ? "tv" : "movie";
      var cacheKey = kind + ":" + tmdbId;
      var hit = TMDB_CACHE[cacheKey];
      if (hit && Date.now() - hit.at < TMDB_CACHE_TTL) {
        return Promise.resolve(hit.info ? merge({}, hit.info, { titles: hit.info.titles.slice() }) : null);
      }
      var url = TMDB_BASE + "/" + kind + "/" + encodeURIComponent(tmdbId) + "?api_key=" + tmdbKey() + "&language=es-MX&append_to_response=alternative_titles,external_ids";
      return requestJson(url, { timeout: 12e3, retries: 0, headers: { Accept: "application/json" } }).then(function(data) {
        if (!data) {
          TMDB_CACHE[cacheKey] = { at: Date.now(), info: null };
          return null;
        }
        var titles = [];
        var push = function(value) {
          var text = String(value || "").trim();
          if (!text) return;
          for (var i2 = 0; i2 < titles.length; i2++) {
            if (normalize(titles[i2]) === normalize(text)) return;
          }
          if (titles.length < 8) titles.push(text);
        };
        push(data.title || data.name);
        push(data.original_title || data.original_name);
        var alt = data.alternative_titles && (data.alternative_titles.titles || data.alternative_titles.results) || [];
        for (var i = 0; i < alt.length; i++) push(alt[i] && alt[i].title);
        var info = {
          titles,
          year: yearOf(data.release_date || data.first_air_date),
          tmdbId: parseInt(tmdbId, 10),
          mediaType: kind,
          imdb: data.external_ids && data.external_ids.imdb_id || data.imdb_id || ""
        };
        var keys = [];
        for (var key in TMDB_CACHE) {
          if (Object.prototype.hasOwnProperty.call(TMDB_CACHE, key)) keys.push(key);
        }
        if (keys.length >= TMDB_CACHE_MAX) {
          delete TMDB_CACHE[keys[0]];
        }
        TMDB_CACHE[cacheKey] = { at: Date.now(), info };
        return merge({}, info, { titles: titles.slice() });
      }).catch(function() {
        return null;
      });
    }
    function searchTitles(tmdb, fallbackTitle) {
      if (tmdb && tmdb.titles && tmdb.titles.length) return tmdb.titles.slice(0, 5);
      return fallbackTitle ? [fallbackTitle] : [];
    }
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
        var aheadText = text.slice(m.index, m.index + (options.window || 900));
        var yearMatch = aheadText.match(/\b(19|20)\d{2}\b/);
        if (!yearMatch) {
          var behindText = text.slice(from, m.index);
          var behindMatch = behindText.match(/\b(19|20)\d{2}\b/);
          yearMatch = behindMatch;
        }
        out.push({
          title: cleanTitle(title),
          kind,
          slug,
          href: /^https?:/i.test(href) ? href : "",
          path: clean,
          year: yearMatch ? parseInt(yearMatch[0], 10) : 0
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
    var NO_REFERER_HOSTS = /vimeos|vimeus|vms\.sh/i;
    var NEEDS_REFERER_HOSTS = /vidhide|minochinos|dintezuvio|dramiyos|hidephp|vhide|streamwish|hlswish|strwish|hglink|ghbrisk|awish|flaswish|filemoon|moonplayer|filelions|lulustream|luluvdo|waaw|netu|voe|streamtape|strtape|goodstream|vidara/i;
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
        if (/^origin$/i.test(name)) continue;
        if (/^referer$/i.test(name)) {
          if (!referer) referer = source[key];
          continue;
        }
        if (/^user-agent$/i.test(name)) continue;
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
    function rejectsReferer(url) {
      return NO_REFERER_HOSTS.test(String(url || ""));
    }
    function needsReferer(url) {
      return NEEDS_REFERER_HOSTS.test(String(url || ""));
    }
    function isHls(url) {
      var u = String(url || "");
      return /\.m3u8(\?|$)/i.test(u) || /\/(?:hls|hls2|hls3|playlist|master)(?:\/|\?|$)/i.test(u) || /(?:^|[?&])(?:type|format|ext)=m3u8(?:&|$)/i.test(u) || /index-v1-a1/i.test(u);
    }
    function tmdbIdOf(id, context) {
      var raw = String(context && context.tmdbId || id || "");
      var direct = raw.match(/^tmdb:(\d+)/i) || raw.match(/^(\d+)$/);
      if (direct) return direct[1];
      var anywhere = raw.match(/tmdb:(\d+)/i);
      return anywhere ? anywhere[1] : "";
    }
    function makeStream(name, title, url, quality, headers, providerId) {
      var type = "mp4";
      if (isHls(url)) type = "m3u8";
      else if (/\.mkv(\?|$)/i.test(String(url || ""))) type = "mkv";
      else if (/^magnet:/i.test(String(url || "")) || /\.torrent(\?|$)/i.test(String(url || ""))) type = "torrent";
      var playHeaders = headers && type !== "torrent" ? playbackHeaders(url, headers) : headers || {};
      var stream = {
        name,
        title,
        url,
        quality: quality || qualityFromUrl(url),
        headers: playHeaders,
        type
      };
      if (providerId) stream.provider = providerId;
      return stream;
    }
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
    module2.exports = {
      FALLBACK_TMDB_API_KEY,
      tmdbKey,
      UA,
      DEFAULT_TIMEOUT,
      log,
      sleep,
      withTimeout,
      deadline,
      langRank,
      sortByLang,
      merge,
      request,
      requestJson,
      originOf,
      absoluteUrl,
      decodeEntities,
      stripTags,
      normalize,
      yearOf,
      cleanTitle,
      extractCards,
      metaContent,
      titleFromHtml,
      scoreCandidate,
      pickCandidate,
      tmdbInfo,
      tmdbIdOf,
      searchTitles,
      qualityFromUrl,
      isHls,
      makeStream,
      playbackHeaders,
      rejectsReferer,
      needsReferer,
      dedupe
    };
  }
});

// lib/crypto.js
var require_crypto = __commonJS({
  "lib/crypto.js"(exports2, module2) {
    var B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    function b64ToBytes(input) {
      var clean = String(input || "").replace(/[\r\n\s]/g, "").replace(/-/g, "+").replace(/_/g, "/");
      var out = [];
      var buffer = 0;
      var bits = 0;
      for (var i = 0; i < clean.length; i++) {
        var ch = clean.charAt(i);
        if (ch === "=") break;
        var value = B64_CHARS.indexOf(ch);
        if (value === -1) continue;
        buffer = buffer << 6 | value;
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          out.push(buffer >> bits & 255);
        }
      }
      return out;
    }
    function bytesToB64(bytes) {
      var out = "";
      for (var i = 0; i < bytes.length; i += 3) {
        var b0 = bytes[i];
        var b1 = bytes[i + 1];
        var b2 = bytes[i + 2];
        out += B64_CHARS[b0 >> 2];
        out += B64_CHARS[(b0 & 3) << 4 | (b1 === void 0 ? 0 : b1) >> 4];
        out += b1 === void 0 ? "=" : B64_CHARS[(b1 & 15) << 2 | (b2 === void 0 ? 0 : b2) >> 6];
        out += b2 === void 0 ? "=" : B64_CHARS[b2 & 63];
      }
      return out;
    }
    function b64ToUtf8(input) {
      return bytesToUtf8(b64ToBytes(input));
    }
    function utf8ToB64(text) {
      return bytesToB64(utf8ToBytes(text));
    }
    function bytesToUtf8(bytes) {
      var out = "";
      for (var i = 0; i < bytes.length; i++) {
        var b = bytes[i];
        if (b < 128) out += String.fromCharCode(b);
        else if (b < 224) out += String.fromCharCode((b & 31) << 6 | bytes[++i] & 63);
        else if (b < 240) {
          out += String.fromCharCode((b & 15) << 12 | (bytes[++i] & 63) << 6 | bytes[++i] & 63);
        } else {
          var cp = ((b & 7) << 18 | (bytes[++i] & 63) << 12 | (bytes[++i] & 63) << 6 | bytes[++i] & 63) - 65536;
          out += String.fromCharCode(55296 + (cp >> 10), 56320 + (cp & 1023));
        }
      }
      return out;
    }
    function utf8ToBytes(text) {
      var str = String(text || "");
      var out = [];
      for (var i = 0; i < str.length; i++) {
        var code = str.charCodeAt(i);
        if (code < 128) out.push(code);
        else if (code < 2048) {
          out.push(192 | code >> 6, 128 | code & 63);
        } else if (code >= 55296 && code <= 56319) {
          var next = str.charCodeAt(++i);
          var cp = 65536 + (code - 55296 << 10) + (next - 56320);
          out.push(240 | cp >> 18, 128 | cp >> 12 & 63, 128 | cp >> 6 & 63, 128 | cp & 63);
        } else {
          out.push(224 | code >> 12, 128 | code >> 6 & 63, 128 | code & 63);
        }
      }
      return out;
    }
    function bytesToHex(bytes) {
      var out = "";
      for (var i = 0; i < bytes.length; i++) {
        var b = bytes[i] & 255;
        out += (b < 16 ? "0" : "") + b.toString(16);
      }
      return out;
    }
    function hexToBytes(hex) {
      var clean = String(hex || "");
      var out = [];
      for (var i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.substr(i, 2), 16));
      return out;
    }
    var SHA_K = [
      1116352408,
      1899447441,
      3049323471,
      3921009573,
      961987163,
      1508970993,
      2453635748,
      2870763221,
      3624381080,
      310598401,
      607225278,
      1426881987,
      1925078388,
      2162078206,
      2614888103,
      3248222580,
      3835390401,
      4022224774,
      264347078,
      604807628,
      770255983,
      1249150122,
      1555081692,
      1996064986,
      2554220882,
      2821834349,
      2952996808,
      3210313671,
      3336571891,
      3584528711,
      113926993,
      338241895,
      666307205,
      773529912,
      1294757372,
      1396182291,
      1695183700,
      1986661051,
      2177026350,
      2456956037,
      2730485921,
      2820302411,
      3259730800,
      3345764771,
      3516065817,
      3600352804,
      4094571909,
      275423344,
      430227734,
      506948616,
      659060556,
      883997877,
      958139571,
      1322822218,
      1537002063,
      1747873779,
      1955562222,
      2024104815,
      2227730452,
      2361852424,
      2428436474,
      2756734187,
      3204031479,
      3329325298
    ];
    var SHA_INIT = [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];
    function sha256Bytes(input) {
      var bytes = input || [];
      var bitLen = bytes.length * 8;
      var total = bytes.length + 9;
      var blocks = Math.ceil(total / 64);
      var padded = new Uint8Array(blocks * 64);
      for (var i = 0; i < bytes.length; i++) padded[i] = bytes[i] & 255;
      padded[bytes.length] = 128;
      var high = Math.floor(bitLen / 4294967296);
      var low = bitLen >>> 0;
      var end = blocks * 64;
      padded[end - 8] = high >>> 24 & 255;
      padded[end - 7] = high >>> 16 & 255;
      padded[end - 6] = high >>> 8 & 255;
      padded[end - 5] = high & 255;
      padded[end - 4] = low >>> 24 & 255;
      padded[end - 3] = low >>> 16 & 255;
      padded[end - 2] = low >>> 8 & 255;
      padded[end - 1] = low & 255;
      var h = new Uint32Array(SHA_INIT);
      var w = new Uint32Array(64);
      for (var block = 0; block < blocks; block++) {
        var off = block * 64;
        for (var t = 0; t < 16; t++) {
          var j = off + t * 4;
          w[t] = (padded[j] << 24 | padded[j + 1] << 16 | padded[j + 2] << 8 | padded[j + 3]) >>> 0;
        }
        for (var t2 = 16; t2 < 64; t2++) {
          var x = w[t2 - 15];
          var y = w[t2 - 2];
          var s0 = (x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3;
          var s1 = (y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10;
          w[t2] = w[t2 - 16] + s0 + w[t2 - 7] + s1 >>> 0;
        }
        var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
        for (var i2 = 0; i2 < 64; i2++) {
          var S1 = (e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7);
          var ch = e & f ^ ~e & g;
          var temp1 = hh + S1 + ch + SHA_K[i2] + w[i2] >>> 0;
          var S0 = (a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10);
          var maj = a & b ^ a & c ^ b & c;
          var temp2 = S0 + maj >>> 0;
          hh = g;
          g = f;
          f = e;
          e = d + temp1 >>> 0;
          d = c;
          c = b;
          b = a;
          a = temp1 + temp2 >>> 0;
        }
        h[0] = h[0] + a >>> 0;
        h[1] = h[1] + b >>> 0;
        h[2] = h[2] + c >>> 0;
        h[3] = h[3] + d >>> 0;
        h[4] = h[4] + e >>> 0;
        h[5] = h[5] + f >>> 0;
        h[6] = h[6] + g >>> 0;
        h[7] = h[7] + hh >>> 0;
      }
      var out = [];
      for (var k = 0; k < 8; k++) {
        out.push(h[k] >>> 24 & 255, h[k] >>> 16 & 255, h[k] >>> 8 & 255, h[k] & 255);
      }
      return out;
    }
    function sha256Hex(text) {
      return bytesToHex(sha256Bytes(utf8ToBytes(text)));
    }
    var SBOX = [
      99,
      124,
      119,
      123,
      242,
      107,
      111,
      197,
      48,
      1,
      103,
      43,
      254,
      215,
      171,
      118,
      202,
      130,
      201,
      125,
      250,
      89,
      71,
      240,
      173,
      212,
      162,
      175,
      156,
      164,
      114,
      192,
      183,
      253,
      147,
      38,
      54,
      63,
      247,
      204,
      52,
      165,
      229,
      241,
      113,
      216,
      49,
      21,
      4,
      199,
      35,
      195,
      24,
      150,
      5,
      154,
      7,
      18,
      128,
      226,
      235,
      39,
      178,
      117,
      9,
      131,
      44,
      26,
      27,
      110,
      90,
      160,
      82,
      59,
      214,
      179,
      41,
      227,
      47,
      132,
      83,
      209,
      0,
      237,
      32,
      252,
      177,
      91,
      106,
      203,
      190,
      57,
      74,
      76,
      88,
      207,
      208,
      239,
      170,
      251,
      67,
      77,
      51,
      133,
      69,
      249,
      2,
      127,
      80,
      60,
      159,
      168,
      81,
      163,
      64,
      143,
      146,
      157,
      56,
      245,
      188,
      182,
      218,
      33,
      16,
      255,
      243,
      210,
      205,
      12,
      19,
      236,
      95,
      151,
      68,
      23,
      196,
      167,
      126,
      61,
      100,
      93,
      25,
      115,
      96,
      129,
      79,
      220,
      34,
      42,
      144,
      136,
      70,
      238,
      184,
      20,
      222,
      94,
      11,
      219,
      224,
      50,
      58,
      10,
      73,
      6,
      36,
      92,
      194,
      211,
      172,
      98,
      145,
      149,
      228,
      121,
      231,
      200,
      55,
      109,
      141,
      213,
      78,
      169,
      108,
      86,
      244,
      234,
      101,
      122,
      174,
      8,
      186,
      120,
      37,
      46,
      28,
      166,
      180,
      198,
      232,
      221,
      116,
      31,
      75,
      189,
      139,
      138,
      112,
      62,
      181,
      102,
      72,
      3,
      246,
      14,
      97,
      53,
      87,
      185,
      134,
      193,
      29,
      158,
      225,
      248,
      152,
      17,
      105,
      217,
      142,
      148,
      155,
      30,
      135,
      233,
      206,
      85,
      40,
      223,
      140,
      161,
      137,
      13,
      191,
      230,
      66,
      104,
      65,
      153,
      45,
      15,
      176,
      84,
      187,
      22
    ];
    var INV_SBOX = [];
    var RCON = [1, 2, 4, 8, 16, 32, 64, 128, 27, 54];
    function xtime(value) {
      return (value << 1 ^ (value & 128 ? 27 : 0)) & 255;
    }
    function mul(a, b) {
      var result = 0;
      var x = a & 255;
      var y = b & 255;
      while (y) {
        if (y & 1) result ^= x;
        x = xtime(x);
        y >>= 1;
      }
      return result & 255;
    }
    (function buildInvSbox() {
      for (var i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
    })();
    function expandKey(key) {
      var keyBytes = key.slice(0, 32);
      var Nk = 8;
      var Nr = 14;
      var expanded = new Uint8Array(16 * (Nr + 1));
      for (var i = 0; i < keyBytes.length; i++) expanded[i] = keyBytes[i];
      var rconIndex = 0;
      for (var i2 = 32; i2 < expanded.length; i2 += 4) {
        var temp = [expanded[i2 - 4], expanded[i2 - 3], expanded[i2 - 2], expanded[i2 - 1]];
        if (i2 % 32 === 0) {
          temp = [temp[1], temp[2], temp[3], temp[0]];
          temp[0] = SBOX[temp[0]];
          temp[1] = SBOX[temp[1]];
          temp[2] = SBOX[temp[2]];
          temp[3] = SBOX[temp[3]];
          temp[0] ^= RCON[rconIndex++];
        } else if (i2 % 32 === 16) {
          temp[0] = SBOX[temp[0]];
          temp[1] = SBOX[temp[1]];
          temp[2] = SBOX[temp[2]];
          temp[3] = SBOX[temp[3]];
        }
        expanded[i2] = expanded[i2 - 32] ^ temp[0];
        expanded[i2 + 1] = expanded[i2 - 31] ^ temp[1];
        expanded[i2 + 2] = expanded[i2 - 30] ^ temp[2];
        expanded[i2 + 3] = expanded[i2 - 29] ^ temp[3];
      }
      return { roundKeys: expanded, rounds: Nr };
    }
    function addRoundKey(state, keys, offset) {
      for (var i = 0; i < 16; i++) state[i] ^= keys[offset + i];
    }
    function invShiftRows(state) {
      var tmp;
      tmp = state[13];
      state[13] = state[9];
      state[9] = state[5];
      state[5] = state[1];
      state[1] = tmp;
      tmp = state[2];
      state[2] = state[10];
      state[10] = tmp;
      tmp = state[6];
      state[6] = state[14];
      state[14] = tmp;
      tmp = state[3];
      state[3] = state[7];
      state[7] = state[11];
      state[11] = state[15];
      state[15] = tmp;
    }
    function invSubBytes(state) {
      for (var i = 0; i < 16; i++) state[i] = INV_SBOX[state[i]];
    }
    function invMixColumns(state) {
      for (var c = 0; c < 4; c++) {
        var i = c * 4;
        var a0 = state[i], a1 = state[i + 1], a2 = state[i + 2], a3 = state[i + 3];
        state[i] = mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9);
        state[i + 1] = mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13);
        state[i + 2] = mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11);
        state[i + 3] = mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14);
      }
    }
    function decryptBlock(block, expanded) {
      var keys = expanded.roundKeys;
      var state = new Uint8Array(16);
      for (var i = 0; i < 16; i++) state[i] = block[i];
      addRoundKey(state, keys, expanded.rounds * 16);
      for (var round = expanded.rounds - 1; round >= 1; round--) {
        invShiftRows(state);
        invSubBytes(state);
        addRoundKey(state, keys, round * 16);
        invMixColumns(state);
      }
      invShiftRows(state);
      invSubBytes(state);
      addRoundKey(state, keys, 0);
      return state;
    }
    function aesCbcDecrypt(cipherBytes, keyBytes, ivBytes) {
      try {
        var expanded = expandKey(keyBytes);
        var out = [];
        var prev = ivBytes.slice(0, 16);
        for (var off = 0; off + 16 <= cipherBytes.length; off += 16) {
          var block = cipherBytes.slice(off, off + 16);
          var plain = decryptBlock(block, expanded);
          for (var i = 0; i < 16; i++) out.push(plain[i] ^ prev[i]);
          prev = block;
        }
        if (out.length) {
          var pad = out[out.length - 1];
          if (pad > 0 && pad <= 16 && pad <= out.length) {
            var valid = true;
            for (var p = out.length - pad; p < out.length; p++) {
              if (out[p] !== pad) {
                valid = false;
                break;
              }
            }
            if (valid) out = out.slice(0, out.length - pad);
          }
        }
        return out;
      } catch (e) {
        return null;
      }
    }
    function decryptIvPrefixed(cipherText, keyHexOrBytes) {
      try {
        var key = typeof keyHexOrBytes === "string" ? hexToBytes(keyHexOrBytes) : keyHexOrBytes;
        var raw = b64ToBytes(cipherText);
        if (!raw || raw.length < 32) return null;
        var iv = raw.slice(0, 16);
        var body = raw.slice(16);
        var plain = aesCbcDecrypt(body, key, iv);
        if (!plain) return null;
        return bytesToUtf8(plain).replace(/\u0060/g, "").trim();
      } catch (e) {
        return null;
      }
    }
    function hmacSha256Hex(secret, message) {
      var key = utf8ToBytes(secret);
      if (key.length > 64) key = sha256Bytes(key);
      var ipad = [];
      var opad = [];
      for (var i = 0; i < 64; i++) {
        var k = key[i] || 0;
        ipad.push(k ^ 54);
        opad.push(k ^ 92);
      }
      var inner = sha256Bytes(ipad.concat(utf8ToBytes(message)));
      return bytesToHex(sha256Bytes(opad.concat(inner)));
    }
    function xorKeystream(cipherBytes, secret, ivHex) {
      var out = [];
      var counter = 0;
      while (out.length < cipherBytes.length) {
        var block = sha256Bytes(utf8ToBytes(secret + ":" + ivHex + ":" + counter));
        for (var i = 0; i < block.length && out.length < cipherBytes.length; i++) {
          out.push(cipherBytes[out.length] ^ block[i]);
        }
        counter += 1;
      }
      return out;
    }
    module2.exports = {
      b64ToBytes,
      bytesToB64,
      b64ToUtf8,
      utf8ToB64,
      bytesToUtf8,
      utf8ToBytes,
      bytesToHex,
      hexToBytes,
      sha256Bytes,
      sha256Hex,
      aesCbcDecrypt,
      decryptIvPrefixed,
      hmacSha256Hex,
      xorKeystream
    };
  }
});

// lib/resolvers.js
var require_resolvers = __commonJS({
  "lib/resolvers.js"(exports2, module2) {
    var core2 = require_core();
    var cryptoLib2 = require_crypto();
    var UA = core2.UA;
    var playbackHeaders = core2.playbackHeaders;
    var rejectsReferer = core2.rejectsReferer;
    var needsReferer = core2.needsReferer;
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
      [/vibuxer|byse|myvidplay/i, "Vibuxer"]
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
    var ALPHA_62 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    var ALPHA_95 = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";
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
        return String(payload).replace(/\b[a-zA-Z0-9_$]+\b/g, function(word) {
          var index = unbase(word, radix);
          if (index >= 0 && index < dictionary.length && dictionary[index]) return dictionary[index];
          return word;
        });
      } catch (e) {
        return "";
      }
    }
    function unpackAll(html) {
      var src = String(html || "");
      var out = [];
      if (!/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e/i.test(src)) return out;
      var patterns = [
        /\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/g,
        /\}\("([\s\S]*?)",(\d+),(\d+),"([\s\S]*?)"\.split\("\|"\)/g,
        /\}\s*\(\s*'([\s\S]*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\s*\.split\(\s*'\|'\s*\)/g
      ];
      for (var p = 0; p < patterns.length; p++) {
        var re = patterns[p];
        var m;
        while ((m = re.exec(src)) !== null) {
          if (m[0].length > 8e5) continue;
          var payload = m[1].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
          var unpacked = unpackPayload(payload, parseInt(m[2], 10), m[4].split("|"));
          if (unpacked && out.indexOf(unpacked) === -1) out.push(unpacked);
          if (out.length >= 4) return out;
        }
      }
      return out;
    }
    function collectMedia(text, base) {
      var found = [];
      var raw = String(text || "").replace(/\\\//g, "/").replace(/&amp;/g, "&");
      var re = /(https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4|mkv)(?:\?[^\s"'<>\\]*)?)|(\/[^\s"'<>\\]+?\.(?:m3u8|mp4|mkv)(?:\?[^\s"'<>\\]*)?)/gi;
      var m;
      while ((m = re.exec(raw)) !== null) {
        var url = m[1] || m[2];
        if (!url) continue;
        var abs = core2.absoluteUrl(base, url);
        if (abs && found.indexOf(abs) === -1) found.push(abs);
        if (found.length >= 12) break;
      }
      return found;
    }
    function lookupJsonMedia(text) {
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
        Origin: core2.originOf(embedUrl),
        Accept: "*/*"
      };
    }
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
      for (var i = from; i < text.length && i < from + 8e5; i++) {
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
    function deriveKey(html) {
      var text = String(html || "");
      var challenge = text.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/);
      var salt = text.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/);
      if (challenge && salt) {
        return cryptoLib2.sha256Bytes(cryptoLib2.utf8ToBytes(challenge[1] + salt[1]));
      }
      var powChallenge = text.match(/POW_CHALLENGE\s*=\s*['"]([^'"]+)['"]/);
      var powDifficulty = text.match(/POW_DIFFICULTY\s*=\s*(\d+)/);
      var powSalt = text.match(/POW_SALT\s*=\s*['"]([^'"]+)['"]/);
      if (powChallenge && powDifficulty && powSalt) {
        var zeros = "";
        for (var i = 0; i < parseInt(powDifficulty[1], 10); i++) zeros += "0";
        for (var nonce = 0; nonce < 3e5; nonce++) {
          if (cryptoLib2.sha256Hex(powChallenge[1] + nonce).indexOf(zeros) === 0) {
            return cryptoLib2.sha256Bytes(cryptoLib2.utf8ToBytes(powChallenge[1] + nonce + powSalt[1]));
          }
        }
      }
      return null;
    }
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
            if (embed.type && embed.type !== "video") {
              d += 1;
              continue;
            }
            var plain = cryptoLib2.decryptIvPrefixed(embed.link, key);
            if (!plain || !/^https?:\/\//i.test(plain)) {
              z += 1;
              continue;
            }
            out.push({
              link: plain,
              server: String(embed.servername || "").toLowerCase(),
              lang: String(entry.video_language || "").toUpperCase(),
              type: embed.type || "video"
            });
          }
        }
      }
      if (!out.length && (d || z)) {
        core2.log("[vidurl] sin links", "descargas:" + d, "indescifrables:" + z);
      }
      return out;
    }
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
        var url = core2.decodeEntities(m[1]).replace(/\\\//g, "/");
        if (!/^https?:\/\//i.test(url) || seen[url]) continue;
        seen[url] = true;
        var host = String(url).replace(/^https?:\/\/([^/]+).*$/i, "$1");
        var server = host;
        if (/vidhide/i.test(host)) server = "vidhide";
        else if (/streamwish|hglink|vibuxer/i.test(host)) server = "streamwish";
        out.push({ language: languages[m[2]] || "LAT", server, url });
      }
      return out;
    }
    function normalizeStreamwish(url) {
      var text = String(url || "");
      var m = text.match(/^https?:\/\/(?:[a-z0-9-]+\.)*(?:streamwish|hglink|hlswish|strwish|awish|flaswish)\.[a-z]+\/(?:e|f|v)\/([A-Za-z0-9]+)/i);
      if (!m) return url;
      return "https://vibuxer.com/e/" + m[1];
    }
    function resolveVidurlPage(url, options) {
      var opts = options || {};
      return core2.request(url, { headers: { "User-Agent": UA, Referer: core2.originOf(url) + "/" }, timeout: 15e3 }).then(function(res) {
        if (!res.ok || !res.text) return [];
        var embeds = res.text.indexOf("dataLink") !== -1 ? parseVidurlPage(res.text) : [];
        if (!embeds.length) {
          var videoEmbeds = parseVideoPage(res.text);
          embeds = videoEmbeds.map(function(e) {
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
          budgetMs: opts.budgetMs || 18e3
        });
      }).catch(function() {
        return [];
      });
    }
    function resolveVidhide(embedUrl) {
      return core2.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var blocks = unpackAll(res.text);
        var candidates = [];
        for (var i = 0; i < blocks.length; i++) {
          var linksMatch = blocks[i].match(/var\s+links\s*=\s*(\{[\s\S]*?\});/);
          if (linksMatch) {
            try {
              var links = JSON.parse(linksMatch[1]);
              candidates.push(links.hls4, links.hls2, links.hls3, links.hls, links.mp4);
            } catch (e) {
            }
          }
          candidates = candidates.concat(collectMedia(blocks[i], embedUrl));
        }
        candidates = candidates.concat(collectMedia(res.text, embedUrl));
        candidates = candidates.filter(Boolean);
        var best = pickBest(candidates);
        if (!best) return null;
        return {
          url: core2.absoluteUrl(embedUrl, best),
          quality: core2.qualityFromUrl(best),
          headers: { "User-Agent": UA, Referer: embedUrl, Origin: core2.originOf(embedUrl) },
          server: "VidHide"
        };
      });
    }
    var NO_REFERER = { "User-Agent": UA };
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
      return core2.request(embedUrl, { headers: { "User-Agent": UA }, timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var direct = vimeosFromHtml(res.text, embedUrl);
        if (direct) return direct;
        var posted = submitPlaybackForm(res.text, embedUrl);
        if (!posted) return null;
        return posted.then(function(r2) {
          if (!r2 || !r2.ok || !r2.text) return null;
          return vimeosFromHtml(r2.text, embedUrl);
        });
      });
    }
    function resolveVimeusPayload(embedUrl) {
      return core2.request(embedUrl, { headers: { "User-Agent": UA }, timeout: 14e3 }).then(function(res) {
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
        var list = payload && payload.embeds || [];
        var inner = [];
        for (var i = 0; i < list.length && inner.length < 4; i++) {
          var url = String(list[i] && list[i].url || "");
          if (!/^https?:\/\//i.test(url)) continue;
          if (/vimeus/i.test(url)) continue;
          if (inner.indexOf(url) === -1) inner.push(url);
        }
        if (!inner.length) return null;
        return resolveEmbedList(inner, { concurrency: 2, budgetMs: 14e3 }).then(function(resolved) {
          var first = (resolved || [])[0];
          if (!first) return null;
          return {
            url: first.url,
            quality: first.quality || core2.qualityFromUrl(first.url),
            headers: joinHeaders(NO_REFERER, first.url),
            server: first.server || "Vimeus"
          };
        });
      });
    }
    function resolveUnlimplay(embedUrl) {
      var noRef = { "User-Agent": UA };
      return core2.request(embedUrl, { headers: noRef, timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var html = res.text;
        var direct = pickBest(collectMedia(html, embedUrl).concat(lookupJsonMedia(html)));
        if (direct && !/unlimplay\.com/i.test(direct)) {
          return {
            url: core2.absoluteUrl(embedUrl, direct),
            quality: core2.qualityFromUrl(direct),
            headers: { "User-Agent": UA, Referer: embedUrl },
            server: "UnLimPlay"
          };
        }
        var known = [];
        var urlRe = /https?:\/\/(?:[a-z0-9-]+\.)*(?:vimeos|vimeus|vidhide|minochinos|streamwish|hglink|hlswish|embedwish|filemoon|voe|streamtape|goodstream|vidara|vibuxer)\.[a-z]+[^\s"'\\)<]*/gi;
        var m;
        while ((m = urlRe.exec(html)) !== null) {
          var found = m[0].replace(/\\\//g, "/").replace(/[",]+$/, "");
          if (known.indexOf(found) === -1) known.push(found);
        }
        var api = unlimplayApiFor(embedUrl);
        var fromApi = api ? core2.requestJson(api, { timeout: 9e3, retries: 0, headers: { Accept: "application/json", "User-Agent": UA } }).then(function(data) {
          var out = [];
          var list = data && data.sources || [];
          for (var i = 0; i < list.length; i++) {
            var item = list[i] || {};
            if (item.url && /^https?:\/\//i.test(item.url) && out.indexOf(item.url) === -1) out.push(item.url);
          }
          return out;
        }).catch(function() {
          return [];
        }) : Promise.resolve([]);
        return fromApi.then(function(apiLinks) {
          var links = known.slice(0, 6);
          for (var i = 0; i < apiLinks.length && links.length < 8; i++) {
            if (links.indexOf(apiLinks[i]) === -1) links.push(apiLinks[i]);
          }
          if (!links.length) return null;
          return resolveEmbedList(links, { concurrency: 3, budgetMs: 16e3 }).then(function(resolved) {
            var first = (resolved || [])[0];
            if (!first) return null;
            return {
              url: first.url,
              quality: first.quality || core2.qualityFromUrl(first.url),
              headers: first.headers || { "User-Agent": UA },
              server: first.server || "UnLimPlay"
            };
          });
        });
      });
    }
    function unlimplayApiFor(embedUrl) {
      var m = String(embedUrl || "").match(
        /unlimplay\.[a-z]+\/(?:f\/)?embed\/(movie|tv|anime|novel|wwe)\/([^/?#]+)(?:\/(\d+)\/(\d+))?/i
      );
      if (!m) return "";
      return "https://unlimplay.com/api/v1/" + m[1].toLowerCase() + "/" + m[2] + (m[3] && m[4] ? "/" + m[3] + "/" + m[4] : "");
    }
    function resolveVideoApp(embedUrl) {
      var noRef = { "User-Agent": UA };
      return core2.request(embedUrl, { headers: noRef, timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var direct = pickBest(collectMedia(res.text, embedUrl).concat(lookupJsonMedia(res.text)));
        if (direct) return videoAppStream(embedUrl, direct, null);
        if (/id=["']playback["']/i.test(res.text)) return finishVideoApp(res.text, embedUrl);
        var iframe = res.text.match(/<iframe[^>]+src=["']([^"']+)["']/i);
        if (!iframe) {
          var grant0 = readGrant(res.text);
          if (grant0) return videoAppStream(embedUrl, grant0.url, grant0.credential);
          return null;
        }
        var innerUrl = core2.absoluteUrl(embedUrl, core2.decodeEntities(iframe[1]));
        if (!innerUrl) return null;
        var origin = "";
        try {
          origin = embedUrl.replace(/^(https?:\/\/[^/]+).*$/i, "$1") + "/";
        } catch (e) {
          origin = "";
        }
        return core2.request(innerUrl, { headers: { "User-Agent": UA, Referer: origin }, timeout: 14e3 }).then(function(inner) {
          if (!inner.ok || !inner.text) return null;
          return finishVideoApp(inner.text, innerUrl);
        });
      });
    }
    function finishVideoApp(html, baseUrl) {
      var grant = readGrant(html);
      if (grant) return videoAppStream(baseUrl, grant.url, grant.credential);
      var posted = submitPlaybackForm(html, baseUrl);
      if (posted) {
        return posted.then(function(r3) {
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
        pairs.push(encodeURIComponent(name) + "=" + encodeURIComponent(core2.decodeEntities(value)));
      }
      var origin = "";
      try {
        origin = pageUrl.replace(/^(https?:\/\/[^/]+).*$/i, "$1");
      } catch (e) {
        origin = "";
      }
      return core2.request(core2.absoluteUrl(pageUrl, core2.decodeEntities(action)), {
        method: "POST",
        headers: {
          "User-Agent": UA,
          Referer: pageUrl,
          Origin: origin,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: pairs.join("&"),
        timeout: 14e3,
        retries: 0
      });
    }
    function readGrant(html) {
      var text = String(html || "");
      var credential = (text.match(/"credential"\s*:\s*"([0-9a-f]{64})"/i) || [])[1];
      var url = (text.match(/"url"\s*:\s*"([^"]+\.m3u8[^"]*)"/i) || [])[1];
      if (!url) return null;
      return { credential: credential || null, url: core2.decodeEntities(url).replace(/\\\//g, "/") };
    }
    function normalizeVimeosHost(url) {
      var u = String(url || "");
      var re = /https?:\/\/(?:[a-zA-Z0-9_.-]+\.)?vimeos\.(?:zip|net)/i;
      if (!re.test(u)) return u;
      var srv = (u.match(/[?&]srv=(s\d+)/i) || [])[1];
      if (srv) {
        return u.replace(re, "https://" + srv.toLowerCase() + ".vimeos.net");
      }
      return u.replace(re, "https://vimeos.net");
    }
    function videoAppStream(baseUrl, mediaUrl, credential) {
      var url = normalizeVimeosHost(core2.absoluteUrl(baseUrl, mediaUrl));
      var headers = { "User-Agent": UA };
      if (credential) headers["X-XVS-Playback"] = credential;
      return {
        url,
        quality: core2.qualityFromUrl(url),
        headers,
        server: "Vimeos"
      };
    }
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
      return core2.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var blocks = unpackAll(res.text);
        var candidates = [];
        for (var i = 0; i < blocks.length; i++) {
          candidates = candidates.concat(lookupJsonMedia(blocks[i])).concat(collectMedia(blocks[i], embedUrl));
        }
        candidates = candidates.concat(lookupJsonMedia(res.text)).concat(collectMedia(res.text, embedUrl));
        var best = pickBest(candidates.filter(Boolean));
        if (!best) return null;
        var packedUrl = core2.absoluteUrl(embedUrl, best);
        return {
          url: packedUrl,
          quality: core2.qualityFromUrl(packedUrl),
          // El CDN de streamwish/filemoon/vidhide exige el Referer del embed.
          headers: playbackHeaders(packedUrl, null, { referer: embedUrl }),
          server: label || serverLabel(embedUrl)
        };
      });
    }
    function resolveNetu(embedUrl) {
      return core2.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var text = res.text.replace(/\\\//g, "/");
        var m = text.match(/src\s*:\s*['"]([^'"]*\.m3u8[^'"]*)['"]/i) || text.match(/hls\s*:\s*['"]([^'"]*\.m3u8[^'"]*)['"]/i) || text.match(/['"](\/\/[^'"]*\.m3u8[^'"]*)['"]/i);
        if (!m) {
          var media = collectMedia(text, embedUrl);
          if (!media.length) return null;
          return {
            url: media[0],
            quality: core2.qualityFromUrl(media[0]),
            headers: playbackHeaders(media[0], null, { referer: embedUrl }),
            server: "Netu"
          };
        }
        var url = m[1].indexOf("//") === 0 ? "https:" + m[1] : core2.absoluteUrl(embedUrl, m[1]);
        return {
          url,
          quality: core2.qualityFromUrl(url),
          headers: playbackHeaders(url, null, { referer: embedUrl }),
          server: "Netu"
        };
      });
    }
    function resolveVoe(embedUrl) {
      return core2.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var text = res.text.replace(/\\\//g, "/");
        var redirect = text.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/i);
        if (redirect && redirect[1] !== embedUrl) {
          return core2.request(redirect[1], { headers: headersFor(embedUrl), timeout: 14e3 }).then(function(second) {
            if (!second.ok || !second.text) return null;
            return pickVoeUrl(second.text.replace(/\\\//g, "/"), redirect[1]);
          });
        }
        return pickVoeUrl(text, embedUrl);
      }).catch(function() {
        return null;
      });
    }
    function pickVoeUrl(text, base) {
      var m = text.match(/["'](?:file|hls|source|src)["']\s*:\s*["']([^"']*\.m3u8[^"']*)["']/i) || text.match(/["'](\/\/[^"']*\.m3u8[^"']*)["']/i);
      var url = m ? m[1] : null;
      if (!url) {
        var media = collectMedia(text, base);
        if (!media.length) return null;
        url = media[0];
      }
      if (url.indexOf("//") === 0) url = "https:" + url;
      else url = core2.absoluteUrl(base, url);
      return {
        url,
        quality: core2.qualityFromUrl(url),
        headers: { "User-Agent": UA, Referer: "https://voe.sx/" },
        server: "VOE"
      };
    }
    function resolveGeneric(embedUrl, depth) {
      var level = depth === void 0 ? 1 : depth;
      return core2.request(embedUrl, { headers: headersFor(embedUrl), timeout: 14e3 }).then(function(res) {
        if (!res.ok || !res.text) return null;
        var html = res.text;
        var direct = pickBest(collectMedia(html, embedUrl).concat(lookupJsonMedia(html)));
        if (direct) {
          var directUrl = core2.absoluteUrl(embedUrl, direct);
          return {
            url: directUrl,
            quality: core2.qualityFromUrl(directUrl),
            headers: playbackHeaders(directUrl, null, { referer: embedUrl }),
            server: serverLabel(embedUrl)
          };
        }
        if (level > 0) {
          var blocks = unpackAll(html);
          for (var i = 0; i < blocks.length; i++) {
            var packed = pickBest(collectMedia(blocks[i], embedUrl));
            if (packed) {
              var packedUrl = core2.absoluteUrl(embedUrl, packed);
              return {
                url: packedUrl,
                quality: core2.qualityFromUrl(packedUrl),
                headers: playbackHeaders(packedUrl, null, { referer: embedUrl }),
                server: serverLabel(embedUrl)
              };
            }
          }
          if (html.indexOf("dataLink") !== -1) {
            var decrypted = parseVidurlPage(html);
            if (decrypted.length) {
              var embedLinks = decrypted.map(function(item) {
                return item.link;
              });
              return resolveEmbedList(embedLinks, { concurrency: 3, budgetMs: 16e3 }).then(function(list) {
                return list && list.length ? list[0] : null;
              });
            }
          }
          if (/playServerVast|SLD_[A-Z]/.test(html)) {
            var videoEmbeds = parseVideoPage(html);
            if (videoEmbeds.length) {
              var videoLinks = videoEmbeds.map(function(item) {
                return normalizeStreamwish(item.url);
              });
              return resolveEmbedList(videoLinks, { concurrency: 3, budgetMs: 16e3 }).then(function(list) {
                return list && list.length ? list[0] : null;
              });
            }
          }
          var iframe = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
          if (iframe) {
            var nested = core2.absoluteUrl(embedUrl, iframe[1]);
            if (nested && nested !== embedUrl) return resolveGeneric(nested, level - 1);
          }
        }
        return null;
      });
    }
    function pickBest(list) {
      var urls = (list || []).filter(function(u) {
        return u && typeof u === "string" && /^https?:\/\//i.test(u);
      });
      if (!urls.length) return null;
      var ranked = urls.slice().sort(function(a, b) {
        var score = function(u) {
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
    function looksLikeHls(url) {
      var u = String(url || "");
      return /\.m3u8(\?|$)/i.test(u) || /\/(?:hls|hls2|hls3|playlist|master)(?:\/|\?|$)/i.test(u) || /(?:^|[?&])(?:type|format|ext)=m3u8(?:&|$)/i.test(u) || /index-v1-a1/i.test(u);
    }
    function detectResolver(url) {
      var u = String(url || "");
      var serverParam = (u.match(/[?&]server=([^&]+)/i) || [])[1] || "";
      if (/^videoapp/i.test(serverParam)) return resolveVideoApp;
      if (/^vimeos/i.test(serverParam)) return resolveVimeos;
      if (/videoapp\.(mov|zip|com\/e)/i.test(u)) return resolveVideoApp;
      if (/unlimplay/i.test(u)) return resolveUnlimplay;
      if (/vimeus/i.test(u)) return resolveVimeusPayload;
      if (/vimeos/i.test(u)) return resolveVimeos;
      if (/vidhide|minochinos|dintezuvio|dramiyos|hidephp|vhide/i.test(u)) return resolveVidhide;
      if (/waaw|netu/i.test(u)) return resolveNetu;
      if (/voe/i.test(u)) return resolveVoe;
      if (/filemoon|streamwish|hlswish|strwish|filelions|lulustream|luluvdo|vibuxer|byse|vidara|ghbrisk/i.test(u)) {
        return function(embed) {
          return resolvePacked(embed, serverLabel(embed));
        };
      }
      return function(embed) {
        return resolveGeneric(embed, 1);
      };
    }
    function resolveOne(embedUrl) {
      if (!embedUrl) return Promise.resolve(null);
      var resolver = detectResolver(embedUrl);
      return core2.withTimeout(resolver(embedUrl), 16e3, null).then(function(result) {
        if (!result || !result.url) return null;
        if (!/^https?:\/\//i.test(result.url)) return null;
        result.headers = playbackHeaders(result.url, result.headers);
        return result;
      }).catch(function() {
        return null;
      });
    }
    function resolveEmbedList(embedUrls, options) {
      var opts = options || {};
      var limit = opts.concurrency || 4;
      var budget = opts.budgetMs || 2e4;
      var pending = (embedUrls || []).slice(0, opts.max || 8);
      var results = [];
      return new Promise(function(resolve) {
        var finished = false;
        var timer = setTimeout(function() {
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
            resolveOne(url).then(function(result) {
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
    module2.exports = {
      playbackHeaders,
      rejectsReferer,
      needsReferer,
      unpackAll,
      collectMedia,
      serverLabel,
      pickBest,
      resolveVidhide,
      resolveVimeos,
      resolveVimeus: resolveVimeusPayload,
      resolveVideoApp,
      resolveUnlimplay,
      unlimplayApiFor,
      resolveNetu,
      resolveVoe,
      resolvePacked,
      resolveGeneric,
      resolveVidurlPage,
      parseVidurlPage,
      extractDataLink,
      parseVideoPage,
      normalizeStreamwish,
      normalizeVimeosHost,
      deriveKey,
      resolveOne,
      resolveEmbedList,
      looksLikeHls
    };
  }
});

// lib/players.js
var require_players = __commonJS({
  "lib/players.js"(exports2, module2) {
    var core2 = require_core();
    var resolvers2 = require_resolvers();
    function resolveVidurlPage(url) {
      return resolvers2.resolveVidurlPage(url, { concurrency: 4, budgetMs: 18e3 }).then(function(list) {
        return list || [];
      });
    }
    var MM_API = "https://api.moviemaster.lat";
    function mmParams(tmdbId, mediaType, season, episode) {
      var p = "tmdb=" + encodeURIComponent(tmdbId) + "&type=" + (mediaType === "tv" ? "tv" : "movie");
      if (mediaType === "tv") {
        p += "&season=" + encodeURIComponent(season || 1) + "&episode=" + encodeURIComponent(episode || 1);
      }
      return p;
    }
    function mmEmbedUrl(tmdbId, mediaType, season, episode) {
      if (mediaType === "tv") {
        return MM_API + "/e/tv/" + encodeURIComponent(tmdbId) + "/" + (season || 1) + "/" + (episode || 1);
      }
      return MM_API + "/e/movie/" + encodeURIComponent(tmdbId);
    }
    function resolveMovieMaster(embedUrl, tmdbId, mediaType, season, episode) {
      var headers = {
        "User-Agent": core2.UA,
        Referer: embedUrl,
        "Sec-Fetch-Dest": "iframe",
        "Sec-Fetch-Mode": "navigate"
      };
      return core2.request(embedUrl, { headers, timeout: 14e3 }).then(function(res) {
        if (!res || !res.text) return [];
        var uiMatch = res.text.match(/window\.PM_UI\s*=\s*['"]([^'"]+)['"]/) || res.text.match(/PM_UI\s*=\s*['"]([^'"]+)['"]/);
        if (!uiMatch) return [];
        var ui = uiMatch[1];
        var serversUrl = MM_API + "/servers?" + mmParams(tmdbId, mediaType, season, episode) + "&ui=" + encodeURIComponent(ui);
        return core2.requestJson(serversUrl, { headers: core2.merge(headers, { Accept: "application/json" }), timeout: 14e3 }).then(function(data) {
          var servers = data && data.servers || [];
          if (!servers.length) return [];
          var picked = [];
          for (var i = 0; i < servers.length && picked.length < 8; i++) {
            var server = servers[i] || {};
            if (!server.id) continue;
            picked.push(server);
          }
          return Promise.all(
            picked.map(function(server2, index) {
              var videoUrl = MM_API + "/video?" + mmParams(tmdbId, mediaType, season, episode) + "&embed=" + encodeURIComponent(server2.id) + "&noiframe=1&r=1";
              return core2.requestJson(videoUrl, { headers: core2.merge(headers, { Accept: "application/json" }), timeout: 12e3 }).then(function(json) {
                if (!json || !json.url) return null;
                return {
                  url: json.url,
                  lang: String(server2.lang || "").toUpperCase(),
                  quality: json.quality || core2.qualityFromUrl(json.url),
                  server: "MovieMaster \xB7 " + (server2.lang || "Online") + " " + (index + 1)
                };
              }).catch(function() {
                return null;
              });
            })
          ).then(function(list) {
            return list.filter(Boolean);
          });
        });
      }).catch(function() {
        return [];
      });
    }
    var LANG_ORDER = { LAT: 0, LATINO: 0, ESP: 1, CASTELLANO: 1, SUB: 2, VOSE: 3, ENG: 4, EN: 4 };
    function langRank(lang) {
      var key = String(lang || "").toUpperCase();
      return LANG_ORDER[key] === void 0 ? 9 : LANG_ORDER[key];
    }
    function langLabel(lang) {
      var key = String(lang || "").toUpperCase();
      if (key === "LAT" || key === "LATINO") return "Latino";
      if (key === "ESP" || key === "CASTELLANO") return "Castellano";
      if (key === "SUB" || key === "VOSE") return "Subtitulado";
      if (key === "ENG" || key === "EN") return "Ingl\xE9s";
      return key || "Online";
    }
    module2.exports = {
      resolveVidurlPage,
      resolveMovieMaster,
      mmEmbedUrl,
      langRank,
      langLabel,
      resolvers: resolvers2
    };
  }
});

// lib/subs.js
var require_subs = __commonJS({
  "lib/subs.js"(exports2, module2) {
    var core2 = require_core();
    var OS_BASE = "https://opensubtitles-v3.strem.io";
    var LABELS = { spa: "Espa\xF1ol", eng: "Ingl\xE9s", por: "Portugu\xE9s" };
    var WANTED = ["spa", "eng"];
    var MAX = 12;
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
    function iso2Of(lang) {
      if (lang === "spa" || lang === "es") return "es";
      if (lang === "eng" || lang === "en") return "en";
      if (lang === "por" || lang === "pt") return "pt";
      return String(lang || "");
    }
    function imdbFromId(id) {
      var m = String(id || "").match(/tt\d{5,}/);
      return m ? m[0] : "";
    }
    function imdbFromTmdb(tmdbId, mediaType) {
      var kind = mediaType === "tv" || mediaType === "series" ? "tv" : "movie";
      var url = "https://api.themoviedb.org/3/" + kind + "/" + encodeURIComponent(tmdbId) + "/external_ids?api_key=" + core2.tmdbKey();
      return core2.requestJson(url, { timeout: 9e3, retries: 0, headers: { Accept: "application/json" } }).then(function(data) {
        if (!data) return "";
        return data.imdb_id || data.external_ids && data.external_ids.imdb_id || "";
      }).catch(function() {
        return "";
      });
    }
    function resolveVideoId(type, id, context) {
      var ctx = context || {};
      var isSeries = type === "series" || type === "tv";
      var raw = String(id || "");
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
      var tmdb = core2.tmdbIdOf(raw, ctx);
      if (!tmdb) return Promise.resolve("");
      return imdbFromTmdb(tmdb, isSeries ? "tv" : "movie").then(function(imdb) {
        return imdb ? withEpisode(imdb) : "";
      });
    }
    function extraPath(context) {
      var parts = [];
      if (context.filename) parts.push("filename=" + encodeURIComponent(context.filename));
      if (context.videoSize) parts.push("videoSize=" + context.videoSize);
      if (context.videoHash) parts.push("videoHash=" + encodeURIComponent(context.videoHash));
      return parts.length ? "/" + parts.join("&") : "";
    }
    function fetchSubtitles(type, id, context) {
      var ctx = context || {};
      var isSeries = type === "series" || type === "tv";
      return resolveVideoId(type, id, ctx).then(function(vid) {
        if (!vid) return [];
        var url = OS_BASE + "/subtitles/" + (isSeries ? "series" : "movie") + "/" + encodeURIComponent(vid) + extraPath(ctx) + ".json";
        return core2.requestJson(url, { timeout: 9e3, retries: 0, headers: { Accept: "application/json" } }).then(function(data) {
          var list = data && data.subtitles || [];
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
            var name = labelOf(lang) + " \xB7 " + (item.releaseGroup || item.releaseFormat || "OpenSubtitles");
            out.push({
              url: item.url,
              lang,
              language: iso2Of(lang),
              name,
              label: name
            });
          }
          out.sort(function(a, b) {
            return WANTED.indexOf(a.lang) - WANTED.indexOf(b.lang);
          });
          if (out.length > MAX) out = out.slice(0, MAX);
          core2.log("[subs]", vid, out.length + "/" + list.length);
          return out;
        });
      });
    }
    function getSubtitles(type, id, context) {
      return fetchSubtitles(type, id, context).catch(function(err) {
        core2.log("[subs] error", err && err.message);
        return [];
      });
    }
    function attach(streams, type, id, context, budgetMs) {
      var list = streams || [];
      if (!list.length) return Promise.resolve(list);
      return core2.withTimeout(fetchSubtitles(type, id, context), budgetMs || 7e3, []).catch(function() {
        return [];
      }).then(function(subs2) {
        if (!subs2 || !subs2.length) return list;
        for (var i = 0; i < list.length; i++) {
          if (!list[i].subtitles) list[i].subtitles = subs2.slice();
        }
        return list;
      });
    }
    module2.exports = {
      getSubtitles,
      fetchSubtitles,
      attach,
      resolveVideoId,
      normLang,
      iso2Of,
      imdbFromId
    };
  }
});

// plugins/zonaleros.js
var core = require_core();
var cryptoLib = require_crypto();
var resolvers = require_resolvers();
var players = require_players();
var subs = require_subs();
var BASE = "https://www.zona-leros.com";
var HEADERS = {
  "User-Agent": core.UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.6"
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
  var contains = (" " + long + " ").indexOf(" " + short + " ") >= 0 ? 0.6 + 0.4 * short.length / long.length : 0;
  var px = x.split(" ");
  var py = y.split(" ");
  var common = 0;
  for (var i = 0; i < px.length; i++) {
    if (py.indexOf(px[i]) !== -1) common += 1;
  }
  var words = px.length && py.length ? common / Math.max(px.length, py.length) : 0;
  return Math.max(contains, words);
}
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
      if (title) out.push({ title, kind, slug, url, year, index: out.length });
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
  var budget = core.deadline(9e3);
  function step() {
    if (index >= titles.length || budget.expired()) return Promise.resolve(null);
    var query = titles[index++];
    return budget.guard(core.request(BASE + "/search?q=" + encodeURIComponent(query), { headers: HEADERS, timeout: 15e3 }), { ok: false }).then(function(res) {
      var found = res && res.ok ? pickEntry(parseSearch(res.text, isMovie), tmdb) : null;
      return found || step();
    }).catch(function() {
      return step();
    });
  }
  return step();
}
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
function deobfuscate(value) {
  var raw = String(value || "").replace(/^['"]|['"]$/g, "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  var rot = raw.replace(/[a-zA-Z]/g, function(ch) {
    var code = ch.charCodeAt(0);
    var base = code >= 65 && code <= 90 ? 65 : 97;
    return String.fromCharCode((code - base + 13) % 26 + base);
  });
  var decoded = b64(rot);
  if (/^https?:\/\//i.test(decoded)) return decoded;
  var plain = b64(raw);
  if (/^https?:\/\//i.test(plain)) return plain;
  try {
    decoded = decodeURIComponent(decoded);
    if (/^https?:\/\//i.test(decoded)) return decoded;
  } catch (e) {
  }
  return "";
}
function b64(value) {
  try {
    return cryptoLib.b64ToUtf8(String(value));
  } catch (e) {
    return "";
  }
}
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
function parseVideoMap(html) {
  var text = String(html || "");
  var out = [];
  var re = /var\s+video\s*\[\s*"([^"]+)"\s*\]\s*=\s*"([^"]+)"/gi;
  var m;
  while ((m = re.exec(text)) !== null) {
    var url = deobfuscate(m[2]);
    if (url) out.push({ id: m[1], url });
  }
  if (out.length) return out;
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
    out.push({ url, kind: "torrent" });
  }
  var magnet = /(magnet:\?xt=urn:btih:[^"'\s<]+)/gi;
  while ((m = magnet.exec(text)) !== null) {
    if (seen[m[1]]) continue;
    seen[m[1]] = true;
    out.push({ url: m[1], kind: "magnet" });
  }
  return out;
}
function qualityOf(url) {
  var q = core.qualityFromUrl(url);
  return q === "Auto" ? "1080p" : q;
}
function movieServers(pageUrl) {
  return core.request(pageUrl, { headers: core.merge(HEADERS, { Referer: BASE + "/" }), timeout: 16e3 }).then(function(res) {
    if (!res.ok || !res.text) return { servers: [], html: "" };
    var html = res.text;
    var csrf = (html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/i) || [])[1] || "";
    var ids = qualityIds(html).slice(0, 3);
    if (!ids.length || !csrf) {
      return { servers: episodeEmbeds(html).map(function(url) {
        return { url, lang: "LAT" };
      }), html };
    }
    return Promise.all(
      ids.map(function(quality) {
        var body = "calidad_id=" + encodeURIComponent(quality.id) + "&_token=" + encodeURIComponent(csrf);
        return core.request(BASE + "/api/calidades", {
          method: "POST",
          headers: core.merge(HEADERS, {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            Origin: BASE,
            Referer: pageUrl
          }),
          body,
          timeout: 13e3,
          retries: 0
        }).then(function(api) {
          if (!api.ok || !api.text) return [];
          return parseVideoMap(api.text).map(function(item) {
            return { url: item.url, lang: "LAT", quality: quality.label || "", referer: pageUrl };
          });
        }).catch(function() {
          return [];
        });
      })
    ).then(function(groups) {
      var servers = [];
      for (var i = 0; i < groups.length; i++) servers = servers.concat(groups[i]);
      if (!servers.length) {
        servers = episodeEmbeds(html).map(function(url) {
          return { url, lang: "LAT", referer: pageUrl };
        });
      }
      return { servers, html };
    });
  });
}
function episodeServers(pageUrl) {
  return core.request(pageUrl, { headers: core.merge(HEADERS, { Referer: BASE + "/" }), timeout: 16e3 }).then(function(res) {
    if (!res.ok || !res.text) return { servers: [], html: "" };
    var html = res.text;
    var servers = episodeEmbeds(html).map(function(url) {
      return { url, lang: "LAT", referer: pageUrl };
    });
    return { servers, html };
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
      headers: {}
    });
  }
  if (/\.(m3u8|mp4)(\?|$)/i.test(item.url)) {
    return Promise.resolve({
      url: item.url,
      quality: item.quality || qualityOf(item.url),
      lang: item.lang,
      server: "Directo",
      headers: { "User-Agent": core.UA, Referer: item.referer || BASE + "/" }
    });
  }
  return resolvers.resolveOne(item.url).then(function(result) {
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
  return Promise.all(jobs).then(function(list) {
    return list.filter(Boolean);
  });
}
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
    out.push({ url, lang: "spa", label: "Espa\xF1ol \xB7 ZonaLeRoS" });
    if (out.length >= 4) break;
  }
  return out;
}
function withSubs(streams, html, pageUrl, type, id, context) {
  if (!streams.length) return Promise.resolve(streams);
  var site = siteSubs(html, pageUrl || BASE + "/");
  return Promise.all([
    Promise.resolve(site),
    core.withTimeout(subs.fetchSubtitles(type, id, context), 6e3, []).catch(function() {
      return [];
    })
  ]).then(function(pair) {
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
function getStreams(tmdbId, mediaType, season, episode) {
  var isMovie = !(mediaType === "tv" || mediaType === "series");
  var t = isMovie ? null : parseInt(season, 10) || 1;
  var e = isMovie ? null : parseInt(episode, 10) || 1;
  core.log("[ZonaLeRoS] petici\xF3n", mediaType, tmdbId, season, episode);
  var watchPage = "";
  return core.tmdbInfo(tmdbId, isMovie ? "movie" : "tv").then(function(tmdb) {
    if (!tmdb) return null;
    return findEntry(tmdb, isMovie).then(function(found) {
      if (!found) {
        core.log("[ZonaLeRoS] sin coincidencia");
        return null;
      }
      core.log("[ZonaLeRoS] ficha", found.title);
      if (isMovie) {
        watchPage = found.url;
        return movieServers(found.url);
      }
      return core.request(found.url, { headers: HEADERS, timeout: 16e3 }).then(function(res) {
        var href = res.ok ? episodeHref(res.text, t, e) : null;
        if (!href) return { servers: [], html: res.text || "" };
        watchPage = href;
        return episodeServers(href);
      });
    });
  }).then(function(ctx) {
    if (!ctx) return { list: [], html: "" };
    var targets = (ctx.servers || []).slice(0, 6);
    return resolveTargets(targets).then(function(list) {
      if (list.length) return { list, html: ctx.html };
      core.log("[ZonaLeRoS] sin player, se ofrecen las descargas");
      return { list: [], html: ctx.html };
    });
  }).then(function(res) {
    var streams = [];
    var ordered = core.sortByLang(res.list);
    for (var i = 0; i < ordered.length; i++) {
      var item = ordered[i];
      if (!item || !item.url) continue;
      var quality = item.quality && item.quality !== "Auto" ? item.quality : qualityOf(item.url);
      var server = item.server || resolvers.serverLabel(item.url);
      var lang = players.langLabel(item.lang || "LAT");
      var tag = isMovie ? "" : " \xB7 T" + t + "E" + e;
      streams.push(
        core.makeStream(
          "ZonaLeRoS \xB7 " + server,
          quality + " \xB7 " + lang + " \xB7 " + server + tag,
          item.url,
          quality,
          item.headers || {},
          "zonaleros"
        )
      );
    }
    core.log("[ZonaLeRoS] streams", streams.length);
    return withSubs(streams, res.html, watchPage || BASE + "/", isMovie ? "movie" : "series", "tmdb:" + tmdbId, {
      tmdbId,
      season: t,
      episode: e
    });
  }).catch(function(err) {
    core.log("[ZonaLeRoS] error", err && err.message);
    return [];
  });
}
function searchProbe(tmdb, isMovie) {
  var query = (core.searchTitles(tmdb) || [])[0] || "";
  if (!query) return Promise.resolve("sin t\xEDtulo que buscar");
  var url = BASE + "/search?q=" + encodeURIComponent(query);
  return core.request(url, { headers: HEADERS, timeout: 15e3, retries: 0 }).then(function(res) {
    if (!res) return "sin respuesta";
    if (!res.ok) return "HTTP " + res.status + " (bloqueado o ca\xEDdo)";
    var found = parseSearch(res.text, isMovie);
    var hasCards = /card/i.test(res.text);
    return "HTTP 200, " + found.length + " tarjetas, 'card' en HTML: " + hasCards;
  }).catch(function(e) {
    return "error: " + e.message;
  });
}
module.exports = {
  getStreams,
  getSubtitles: subs.getSubtitles,
  __test: {
    similarity,
    parseSearch,
    pickEntry,
    episodeHref,
    deobfuscate,
    parseVideoMap,
    parseCalidades,
    qualityIds,
    episodeEmbeds,
    downloads,
    searchProbe
  }
};
