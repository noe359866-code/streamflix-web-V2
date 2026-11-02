'use strict';

/**
 * Resolvers de servidores de vídeo a HLS (.m3u8).
 *
 * REGLA DURA: solo se devuelve stream si la URL final es .m3u8.
 * Todo lo mp4/mkv/webm se descarta (el addon es HLS-only).
 *
 * Mejoras incluidas:
 * - Verificación real: cada .m3u8 se valida (cabecera #EXTM3U) antes de entregar.
 * - Calidad real: se parsea el manifiesto (RESOLUTION/BANDWIDTH) en vez de "Auto".
 * - Filemoon multi-fuente con labels, desempaquetado tolerante, atob, tags
 *   <video>/<source>, redirecciones de wrappers, Ok.ru por HLS y más familias.
 */

const crypto = require('node:crypto');
const { getPage } = require('./http');
const { isBlocked } = require('./blocklist');
const { extractEmbeds } = require('./embeds');
const {
  absoluteUrl, hostOf, originOf, isHlsUrl, qualityFromUrl, qualityRank,
  prettyServer, decodeHtml, DESKTOP_UA, withTimeout, log, tagDiag,
} = require('./util');

// ---------------------------------------------------------------------------
// Desempacador Dean Edwards ("eval(function(p,a,c,k,e,d)...")
// ---------------------------------------------------------------------------

function tryUnpack(packed, radix, symtab) {
  const r = Number(radix);
  if (!packed || !Number.isFinite(r) || r < 2 || r > 95 || !Array.isArray(symtab) || !symtab.length) return '';
  const a62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const a95 = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';
  let alphabet = '';
  if (r > 36) alphabet = r <= 62 ? a62.slice(0, r) : a95.slice(0, r);
  const unbase = (word) => {
    if (r <= 36) {
      const n = parseInt(word, r);
      return Number.isNaN(n) ? NaN : n;
    }
    let v = 0;
    for (const ch of String(word)) {
      const d = alphabet.indexOf(ch);
      if (d < 0) return NaN;
      v = v * r + d;
    }
    return v;
  };
  try {
    return String(packed).replace(/\b[a-zA-Z0-9_$]+\b/g, (word) => {
      const i = unbase(word);
      return Number.isInteger(i) && i >= 0 && i < symtab.length && symtab[i] ? symtab[i] : word;
    });
  } catch (_) {
    return '';
  }
}

/** Desempaca TODOS los bloques packer del HTML y devuelve los textos. */
function unpackAll(html) {
  const out = [];
  const src = String(html || '');
  if (!/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\b/i.test(src)) return out;
  const patterns = [
    /\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/g,
    /\}\("([\s\S]*?)",(\d+),(\d+),"([\s\S]*?)"\.split\("\|"\)/g,
    // variante con espacios/saltos (packer "bonito")
    /\}\s*\(\s*'([\s\S]*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\s*\.split\(\s*'\|'\s*\)/g,
  ];
  for (const re of patterns) {
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(src)) !== null) {
      if (m[0].length > 600000) continue; // bloque absurdo: saltar
      const payload = m[1].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      const u = tryUnpack(payload, Number(m[2]), m[4].split('|'));
      if (u && !out.includes(u)) out.push(u);
      if (out.length >= 6) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Recolección de .m3u8
// ---------------------------------------------------------------------------

/** Decodifica escapes JS (\\uXXXX, \\xXX, \\/) antes de escanear. */
function unescapeJs(s) {
  return String(s || '')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\//g, '/');
}

function collectM3u8(text, base) {
  const src = unescapeJs(decodeHtml(String(text || '')));
  const found = [];
  const seen = new Set();
  const push = (u) => {
    if (!u) return;
    let v = String(u).trim().replace(/["'<>),;\\]+$/g, '');
    if (!v) return;
    if (v.startsWith('//')) v = 'https:' + v;
    else if (!/^https?:\/\//i.test(v)) {
      const abs = absoluteUrl(v, base);
      if (!abs) return;
      v = abs;
    }
    if (!isHlsUrl(v) || seen.has(v)) return;
    seen.add(v);
    found.push(v);
  };

  // URLs absolutas con .m3u8
  const reAbs = /https?:\/\/[^\s"'<>\\]+\.m3u8(?:[?#][^\s"'<>\\]*)?/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = reAbs.exec(src)) !== null) push(m[0]);

  // CUALQUIER cadena entre comillas con .m3u8 (relativas, //, raras). Cero
  // falsos positivos: debe contener .m3u8 para pasar el filtro.
  const reQuoted = /["']([^"'\s<>]*?\.m3u8(?:[?#][^"'\s<>]*)?)["']/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = reQuoted.exec(src)) !== null) push(m[1]);

  // claves típicas de reproductor: file/hls/hls2/hls3/hls4/source/src/playlist
  const reKey = /["'](?:file|src|source|stream|playlist|hls|hls2|hls3|hls4|file_url|video_url|stream_url)["']\s*:\s*["']([^"']+)["']/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = reKey.exec(src)) !== null) push(m[1]);

  // claves SIN comillas (JW Player): file: "...", hls2: '...', source = "..."
  const reJw = /\b(?:file|src|source|stream|playlist|hls|hls2|hls3|hls4)\s*[:=]\s*["']([^"']+)["']/gi;
  // eslint-disable-next-line no-cond-assign
  while ((m = reJw.exec(src)) !== null) push(m[1]);

  return found;
}

/** .m3u8 escondidos en atob("...") / Base64.decode("..."). */
function collectFromAtob(text, base) {
  const out = [];
  const re = /(?:atob|Base64\.decode)\(\s*["']([A-Za-z0-9+/=\s]{24,}?)["']\s*\)/g;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(text || ''))) !== null) {
    try {
      const dec = Buffer.from(m[1].replace(/\s/g, ''), 'base64').toString('utf8');
      if (dec.includes('.m3u8')) out.push(...collectM3u8(dec, base));
    } catch (_) {}
    if (out.length >= 8) break;
  }
  return [...new Set(out)];
}

/** <video src> / <source src> directos (wrappers simples). */
function collectFromMediaTags(html, base) {
  const out = [];
  const re = /<(?:source|video)\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(html || ''))) !== null) {
    const u = absoluteUrl(m[1], base);
    if (u && isHlsUrl(u) && !out.includes(u)) out.push(u);
    if (out.length >= 6) break;
  }
  return out;
}

/** Escaneo combinado de varios textos. */
function scanTexts(texts, base) {
  const urls = [];
  for (const t of texts || []) {
    if (!t) continue;
    urls.push(...collectM3u8(t, base));
    urls.push(...collectFromAtob(t, base));
    urls.push(...collectFromMediaTags(t, base));
  }
  return [...new Set(urls)];
}

/** Redirección de wrapper: <meta refresh> o JS location. Null si no hay. */
function wrapperRedirect(html, base) {
  const s = String(html || '');
  const meta = /<meta\b[^>]*http-equiv=["']?refresh["']?[^>]*content=["']?\s*\d+\s*;\s*url=([^"'>\s]+)/i.exec(s);
  if (meta) {
    const u = absoluteUrl(meta[1].replace(/['"]/g, ''), base);
    if (u && u !== base) return u;
  }
  const js1 = /(?:window\.location|top\.location|location\.href)(?:\.href)?\s*=\s*["']([^"']+)["']/i.exec(s);
  if (js1) {
    const u = absoluteUrl(js1[1], base);
    if (u && u !== base) return u;
  }
  const js2 = /location\.replace\(\s*["']([^"']+)["']\s*\)/i.exec(s);
  if (js2) {
    const u = absoluteUrl(js2[1], base);
    if (u && u !== base) return u;
  }
  return null;
}

/**
 * Wrappers que esconden la URL real en el path.
 *
 * `embedshortener.co/e/<jwt>` lleva un payload { link: base64(url), server }
 * (lo usan DoramasFlix y otros): decodificarlo evita depender de que el
 * wrapper haga el salto por JavaScript.
 */
function unwrapBase64Embed(url) {
  const s = String(url || '');
  const m = /^https?:\/\/[^/]+\/e\/([A-Za-z0-9_\-.=]+)/i.exec(s);
  if (!m) return null;
  const token = m[1];
  // 1) JWT (header.payload.signature) -> payload.link
  const parts = token.split('.');
  const candidates = [];
  if (parts.length >= 2) candidates.push(parts[1]);
  candidates.push(token);
  for (const part of candidates) {
    try {
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const json = Buffer.from(b64, 'base64').toString('utf8');
      if (!json || json[0] !== '{') continue;
      const data = JSON.parse(json);
      const inner = data && typeof data.link === 'string' ? data.link : '';
      if (!inner) continue;
      const decoded = Buffer.from(inner, 'base64').toString('utf8');
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch (_) {}
  }
  return null;
}

/** Página de error ("File Not Found"...) para abortar rápido. Conservador. */
function isDeadPage(html) {
  const s = String(html || '');
  if (s.length > 25000) return false;
  const head = s.slice(0, 4000);
  return /(file not found|video not found|file was deleted|has been (deleted|removed)|no longer (available|exists)|not available in your country|embedding (is )?disabled|404(\s|-|:|<))/i.test(head);
}

/** Pistas de subtítulos estilo JW Player: tracks:[{file,kind,label}]. */
function langCode(label) {
  const s = String(label || '').trim();
  const table = [
    [/^(espa[ñn]ol|spanish|castellano|latino|spa|esp?)\b/i, 'spa'],
    [/^(english|ingl[ée]s|eng?)\b/i, 'eng'],
    [/^(portugu[ée]s|portuguese|pt)\b/i, 'por'],
    [/^(fran[çc]ais|french|fre|fra|fr)\b/i, 'fra'],
    [/^(italiano|italian|ita|it)\b/i, 'ita'],
    [/^(deutsch|german|alem[áa]n|ger|deu|de)\b/i, 'deu'],
  ];
  for (const [re, code] of table) if (re.test(s)) return code;
  return '';
}

function parseJwTracks(text, base) {
  const out = [];
  try {
    const m = /["']?\btracks["']?\s*:\s*\[([\s\S]*?)\]/.exec(String(text || ''));
    if (!m) return out;
    const objs = m[1].match(/\{[^{}]*\}/g) || [];
    for (const obj of objs) {
      const field = (k) => {
        const mm = new RegExp(`["']?${k}["']?\\s*:\\s*["']([^"']*)["']`).exec(obj);
        return mm ? mm[1] : '';
      };
      const kind = field('kind').toLowerCase();
      if (kind && kind !== 'captions' && kind !== 'subtitles') continue;
      const file = field('file');
      const fmt = (/\.((?:vtt)|(?:srt))(?:[?#]|$)/i.exec(file) || [])[1];
      const label = field('label') || 'Subtítulos';
      const lang = langCode(label) || 'spa';
      const url = fmt ? absoluteUrl(file, base) : null;
      if (!url || out.some((t) => t.url === url)) continue;
      out.push({ url, lang, label });
      if (out.length >= 6) break;
    }
  } catch (_) {}
  return out;
}

/** sources:[{file,label}] (Filemoon y similares) -> [{url,label}]. */
function parsePlayerSources(text, base) {
  const out = [];
  const src = unescapeJs(decodeHtml(String(text || '')));
  const reObj = /\{[^{}]*\bfile\s*:\s*(["'])(.*?)\1[^{}]*\}/g;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = reObj.exec(src)) !== null) {
    const lm = /\blabel\s*:\s*(["'])(.*?)\1/.exec(m[0]);
    const u = absoluteUrl(m[2], base);
    if (!u) continue;
    out.push({ url: u, label: lm ? lm[2] : '' });
    if (out.length >= 12) break;
  }
  return out;
}

/** Calidad desde un label ("720p", "1080p HD", "4K"). Null si ambiguo. */
function labelQuality(label) {
  const s = String(label || '');
  let m = /(\d{3,4})\s*p/i.exec(s);
  if (m) return Number(m[1]) >= 2160 ? '4K' : `${Number(m[1])}p`;
  if (/4\s*k/i.test(s)) return '4K';
  m = /\b(2160|1080|720|480|360|240)\b/.exec(s);
  if (m) return Number(m[1]) >= 2160 ? '4K' : `${m[1]}p`;
  return null;
}

function toStremioSubs(tracks, server) {
  return (tracks || []).slice(0, 6).map((t, i) => ({
    id: `sub-${(server || 'srv').toLowerCase().replace(/[^a-z0-9]+/g, '')}-${t.lang || 'es'}-${i}`,
    lang: t.lang || 'spa',
    url: t.url,
  }));
}

// ---------------------------------------------------------------------------
// Verificación y calidad real del manifiesto HLS
// ---------------------------------------------------------------------------

/** Descarga solo el inicio (Range + cancel) para no traer vídeos enteros. */
async function fetchHeadText(url, headers = {}, maxBytes = 32768, timeoutMs = 7000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const h = { 'User-Agent': DESKTOP_UA, Accept: '*/*', ...(headers || {}) };
    h.Range = `bytes=0-${maxBytes - 1}`;
    const res = await fetch(url, { headers: h, signal: ctrl.signal, redirect: 'follow' });
    const status = res.status || 0;
    let text = '';
    let incomplete = false;
    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let size = 0;
        try {
          for (;;) {
            if (size >= maxBytes) break;
            // eslint-disable-next-line no-await-in-loop
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.length) {
              chunks.push(Buffer.from(value));
              size += value.length;
            }
          }
        } finally {
          try { await reader.cancel(); } catch (_) {}
        }
        text = Buffer.concat(chunks).toString('utf8');
      } else if (typeof res.text === 'function') {
        text = String(await res.text() || '').slice(0, maxBytes * 2);
      }
    } catch (_) {
      incomplete = true; // lectura cortada: no juzgar
    }
    return { status, text, incomplete, finalUrl: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

/** Variantes #EXT-X-STREAM-INF de un manifiesto maestro. */
function parseHlsRenditions(text) {
  const variants = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^#EXT-X-STREAM-INF:(.*)$/.exec(line.trim());
    if (!m) continue;
    const attrs = m[1];
    const bw = /BANDWIDTH=(\d+)/i.exec(attrs);
    const res = /RESOLUTION=(\d+)x(\d+)/i.exec(attrs);
    const codecs = /CODECS="([^"]+)"/i.exec(attrs);
    variants.push({
      bandwidth: bw ? Number(bw[1]) : 0,
      width: res ? Number(res[1]) : 0,
      height: res ? Number(res[2]) : 0,
      codecs: codecs ? codecs[1] : '',
    });
  }
  return {
    isMaster: variants.length > 0,
    isMedia: /#EXTINF/i.test(String(text || '')),
    variants,
  };
}

function heightToQuality(h) {
  if (h >= 2160) return '4K';
  if (h >= 1080) return '1080p';
  if (h >= 720) return '720p';
  if (h >= 480) return '480p';
  if (h >= 360) return '360p';
  if (h > 0) return 'SD';
  return null;
}

function bandwidthToQuality(bw) {
  if (bw >= 15000000) return '4K';
  if (bw >= 6000000) return '1080p';
  if (bw >= 3000000) return '720p';
  if (bw >= 1500000) return '480p';
  if (bw >= 700000) return '360p';
  if (bw > 0) return 'SD';
  return null;
}

/** Mejor calidad de las variantes (resolución primero, bitrate después). */
function renditionQuality(renditions) {
  const vs = (renditions && renditions.variants) || [];
  if (!vs.length) return null;
  const withRes = vs.filter((v) => v.height > 0);
  if (withRes.length) {
    const best = withRes.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
    if (best.width >= 3840 || best.height >= 2160) return '4K';
    return heightToQuality(best.height);
  }
  const withBw = vs.filter((v) => v.bandwidth > 0);
  if (withBw.length) {
    return bandwidthToQuality(withBw.sort((a, b) => b.bandwidth - a.bandwidth)[0].bandwidth);
  }
  return null;
}

/**
 * Verifica un .m3u8 y mejora su etiqueta de calidad.
 * Fail-open: ante duda (timeout, 403, lectura cortada) se CONSERVA.
 * Solo se descarta con evidencia: 404/410 o un 200 que no es playlist.
 */
async function verifyAndLabel(r, timeoutMs = 7000) {
  try {
    const { status, text, incomplete } = await fetchHeadText(r.url, r.headers || {}, 32768, timeoutMs);
    if (incomplete) return { keep: true };
    if (status === 404 || status === 410) return { keep: false };
    const t = String(text || '');
    if (!t) return { keep: true };
    if (!/#EXTM3U/i.test(t)) {
      if (status === 200 || status === 206) return { keep: false };
      return { keep: true };
    }
    const q = renditionQuality(parseHlsRenditions(t));
    return { keep: true, quality: q || undefined };
  } catch (_) {
    return { keep: true };
  }
}

// ---------------------------------------------------------------------------
// Clasificación de hosts
// ---------------------------------------------------------------------------

/** Hosts que solo sirven MP4/descarga: ni se intentan (ahorra tiempo). */
const SKIP_MP4_HOSTS = /(dood(?:stream)?\.|dood\.|mixdrop|mxdrop|streamtape|strtape|stape\.|mp4upload|uqload|sendvid|pixeldrain|1fichier|mediafire|mega\.|mega\.nz|gofile|fireload|uptobox|pastea\.|buzzheavier|krakenfiles|bowfile|katfile|rapidgator|nitroflare)/i;

const VIDHIDE_HOSTS = /(vidhide|vhide|streamhide|guccihide|do7go|ds2play|minochinos|dintezuvio)/i;
const STREAMWISH_HOSTS = /(streamwish|strwish|wishfast|wishembed|flaswish|sfastwish|kswish|atwish|ajmidyad|hglink)/i;
// fastream.to es el host final de los wrappers "trembed" de PelisPedia.
const PACKED_HOSTS = /(filelions|vidguard|vguard|vibuxer|fastream)/i;
const FILEMOON_HOSTS = /filemoon/i;
const LULU_HOSTS = /(lulu| lulustream|luluvdo)/i;
const VOE_HOSTS = /voe/i;
const OKRU_HOSTS = /(^|\.)ok\.ru$/i;
const BYSE_HOSTS = /(^|\.)byse|myvidplay/i;
// Vidara: entrega el HLS por POST /api/stream.
const VIDARA_HOSTS = /(^|\.)vidara\.(?:so|to|com|net)$/i;

function headersFor(embedUrl, referer) {
  const origin = originOf(embedUrl);
  const h = { 'User-Agent': DESKTOP_UA, Referer: referer || embedUrl };
  if (origin && origin.startsWith('http')) h.Origin = origin;
  return h;
}

function pickBest(urls) {
  if (!urls.length) return null;
  const scored = urls.map((u) => {
    const l = u.toLowerCase();
    let s = 0;
    if (/master\.m3u8|index\.m3u8|playlist\.m3u8/i.test(l)) s += 10;
    if (/1080|720/.test(l)) s += 5;
    s -= Math.min(u.length / 100, 5);
    return { u, s };
  }).sort((a, b) => b.s - a.s);
  return scored[0].u;
}

// ---------------------------------------------------------------------------
// Resolvers por familia
// ---------------------------------------------------------------------------

async function resolveFilemoon(embedUrl, referer) {
  const page = await getPage(embedUrl, { referer, timeoutMs: 12000 });
  if (page.directMedia && isHlsUrl(page.url)) {
    return { url: page.url, quality: qualityFromUrl(page.url), headers: headersFor(embedUrl, referer), subtitles: [] };
  }
  const html = page.body || '';
  if (isDeadPage(html)) return null;
  const texts = [html, ...unpackAll(html)];

  // 1) sources:[{file,label}] (multi-calidad real)
  for (const t of texts) {
    const pairs = parsePlayerSources(t, page.url).filter((p) => isHlsUrl(p.url));
    if (pairs.length) {
      const ranked = pairs.map((p) => {
        const lq = labelQuality(p.label);
        return { p, score: (lq ? qualityRank(lq) : qualityRank(qualityFromUrl(p.url))) * 10 + (/master|index|playlist/i.test(p.url) ? 2 : 0) };
      }).sort((a, b) => b.score - a.score);
      const win = ranked[0].p;
      const lq = labelQuality(win.label);
      return {
        url: win.url,
        quality: lq || qualityFromUrl(win.url),
        headers: headersFor(embedUrl, page.url),
        subtitles: parseJwTracks(t, page.url),
      };
    }
  }

  // 2) escaneo combinado
  for (const t of texts) {
    const best = pickBest(scanTexts([t], page.url));
    if (best) {
      return { url: best, quality: qualityFromUrl(best), headers: headersFor(embedUrl, page.url), subtitles: parseJwTracks(t, page.url) };
    }
  }
  return null;
}

async function resolvePackedHls(embedUrl, referer, family) {
  const page = await getPage(embedUrl, { referer, timeoutMs: 12000 });
  if (page.directMedia && isHlsUrl(page.url)) {
    return { url: page.url, quality: qualityFromUrl(page.url), headers: headersFor(embedUrl, referer), subtitles: [] };
  }
  const html = page.body || '';
  if (isDeadPage(html)) return null;
  const origin = originOf(page.url);

  // 1) escaneo directo del HTML
  let best = pickBest(scanTexts([html], page.url));
  if (best) {
    return { url: best, quality: qualityFromUrl(best), headers: headersFor(embedUrl, page.url), subtitles: parseJwTracks(html, page.url) };
  }

  // 2) bloques packer -> claves hls4/hls3/hls2/hls + escaneo
  for (const u of unpackAll(html)) {
    const m = /"hls4"\s*:\s*"([^"]+)"|"hls3"\s*:\s*"([^"]+)"|"hls2"\s*:\s*"([^"]+)"|"hls"\s*:\s*"([^"]+)"/.exec(u)
      || /'hls4'\s*:\s*'([^']+)'|'hls3'\s*:\s*'([^']+)'|'hls2'\s*:\s*'([^']+)'|'hls'\s*:\s*'([^']+)'/.exec(u);
    const rel = m && (m[1] || m[2] || m[3] || m[4]);
    if (rel) {
      const abs = absoluteUrl(rel, page.url) || absoluteUrl(rel, origin + '/') || (rel.startsWith('http') ? rel : origin + rel);
      if (abs && isHlsUrl(abs)) {
        return { url: abs, quality: qualityFromUrl(abs), headers: headersFor(embedUrl, page.url), subtitles: parseJwTracks(u, page.url) };
      }
    }
    best = pickBest(scanTexts([u], page.url));
    if (best) {
      return { url: best, quality: qualityFromUrl(best), headers: headersFor(embedUrl, page.url), subtitles: parseJwTracks(u, page.url) };
    }
  }
  log(family, 'sin HLS en', hostOf(embedUrl));
  return null;
}

async function resolveVidhide(embedUrl, referer) {
  return resolvePackedHls(embedUrl, referer, 'Vidhide');
}

async function resolveStreamwish(embedUrl, referer) {
  return resolvePackedHls(embedUrl, referer, 'StreamWish');
}

async function resolveLulu(embedUrl, referer) {
  // LuluStream: reproductor JW con file .m3u8 (a veces) o mp4 (se descarta).
  const page = await getPage(embedUrl, { referer, timeoutMs: 12000 });
  if (page.directMedia) {
    return isHlsUrl(page.url)
      ? { url: page.url, quality: qualityFromUrl(page.url), headers: headersFor(embedUrl, referer), subtitles: [] }
      : null;
  }
  const html = page.body || '';
  if (isDeadPage(html)) return null;
  const texts = [html, ...unpackAll(html)];
  for (const t of texts) {
    const best = pickBest(scanTexts([t], page.url));
    if (best) {
      // intenta asociar label de calidad si hay sources
      const pairs = parsePlayerSources(t, page.url);
      const hit = pairs.find((p) => p.url === best);
      const lq = hit && labelQuality(hit.label);
      return { url: best, quality: lq || qualityFromUrl(best), headers: headersFor(embedUrl, page.url), subtitles: parseJwTracks(t, page.url) };
    }
  }
  return null;
}

/**
 * VOE: casi siempre MP4 (se descartaría). Se sigue el redirect de
 * "permanentToken" y se acepta SOLO si aparece un .m3u8 real.
 */
async function resolveVoeScan(embedUrl, referer) {
  try {
    let page = await getPage(embedUrl, { referer, timeoutMs: 10000 });
    if (page.directMedia) {
      return isHlsUrl(page.url)
        ? { url: page.url, quality: qualityFromUrl(page.url), headers: headersFor(embedUrl, referer), subtitles: [] }
        : null;
    }
    let html = page.body || '';
    // redirect con token permanente -> sigue 1 salto
    if (/permanentToken/i.test(html)) {
      const m = /window\.location\.href\s*=\s*['"]([^'"]+)['"]/i.exec(html);
      const next = m && absoluteUrl(m[1], page.url);
      if (next && next !== embedUrl) {
        try {
          const p2 = await getPage(next, { referer: embedUrl, timeoutMs: 10000 });
          if (p2.directMedia) {
            return isHlsUrl(p2.url)
              ? { url: p2.url, quality: qualityFromUrl(p2.url), headers: headersFor(embedUrl, next), subtitles: [] }
              : null;
          }
          page = p2;
          html = p2.body || '';
        } catch (_) {}
      }
    }
    if (isDeadPage(html)) return null;
    const texts = [html, ...unpackAll(html)];
    for (const t of texts) {
      const best = pickBest(scanTexts([t], page.url));
      if (best) {
        return { url: best, quality: qualityFromUrl(best), headers: headersFor(embedUrl, page.url), subtitles: parseJwTracks(t, page.url) };
      }
    }
  } catch (_) {}
  return null;
}

/**
 * OK.ru: normalmente MP4, pero el embed a veces expone hlsManifestUrl.
 * Solo se acepta HLS real.
 */
async function resolveOkruScan(embedUrl, referer) {
  try {
    const page = await getPage(embedUrl, { referer: referer || 'https://ok.ru/', timeoutMs: 12000 });
    if (page.directMedia) {
      return isHlsUrl(page.url)
        ? { url: page.url, quality: qualityFromUrl(page.url), headers: headersFor(embedUrl, 'https://ok.ru/'), subtitles: [] }
        : null;
    }
    const html = page.body || '';
    if (/copyrightsRestricted|COPYRIGHTS_RESTRICTED|LIMITED_ACCESS/i.test(html)) return null;
    const clean = html.replace(/\\"/g, '"').replace(/\\u0026/g, '&').replace(/\\/g, '');
    const m = /"hlsManifestUrl"\s*:\s*"([^"]+)"/i.exec(clean);
    if (m) {
      const u = absoluteUrl(m[1], page.url);
      if (u && isHlsUrl(u)) {
        return { url: u, quality: qualityFromUrl(u), headers: headersFor(embedUrl, 'https://ok.ru/'), subtitles: [] };
      }
    }
    const best = pickBest(scanTexts([html, ...unpackAll(html)], page.url));
    if (best) {
      return { url: best, quality: qualityFromUrl(best), headers: headersFor(embedUrl, 'https://ok.ru/'), subtitles: [] };
    }
  } catch (_) {}
  return null;
}

function iframeSrcs(html, base) {
  const out = [];
  const re = /<iframe\b[^>]*>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(String(html || ''))) !== null) {
    const tag = m[0];
    const a = /\b(?:data-src|src)\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!a) continue;
    const u = absoluteUrl(a[1], base);
    if (!u) continue;
    if (/facebook\.com|youtube\.com|google\.com|doubleclick\.net|recaptcha/i.test(u)) continue;
    if (out.includes(u)) continue;
    out.push(u);
    if (out.length >= 4) break;
  }
  return out;
}

/** Genérico: escaneo + redirecciones de wrapper + 1 nivel de iframes. */
async function resolveGeneric(embedUrl, referer, depth = 1, seen = null) {
  const visited = seen || new Set();
  if (visited.has(embedUrl)) return null;
  visited.add(embedUrl);

  const page = await getPage(embedUrl, { referer, timeoutMs: 12000 });
  if (page.directMedia) {
    return isHlsUrl(page.url)
      ? { url: page.url, quality: qualityFromUrl(page.url), headers: headersFor(embedUrl, referer), subtitles: [] }
      : null;
  }
  const html = page.body || '';
  if (isDeadPage(html)) return null;

  const texts = [html, ...unpackAll(html)];
  for (const t of texts) {
    const best = pickBest(scanTexts([t], page.url));
    if (best) {
      const pairs = parsePlayerSources(t, page.url);
      const hit = pairs.find((p) => p.url === best);
      const lq = hit && labelQuality(hit.label);
      return { url: best, quality: lq || qualityFromUrl(best), headers: headersFor(embedUrl, page.url), subtitles: parseJwTracks(t, page.url) };
    }
  }

  if (depth > 0) {
    // wrapper con redirect (meta/JS) -> seguir una vez
    const next = wrapperRedirect(html, page.url);
    if (next && !visited.has(next)) {
      try {
        const r = await resolveGeneric(next, page.url, depth - 1, visited);
        if (r) return r;
      } catch (_) {}
    }
    // iframes anidados
    const frames = iframeSrcs(html, page.url).filter((u) => u !== embedUrl && !visited.has(u));
    for (const f of frames.slice(0, 3)) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const r = await resolveEmbed(f, { referer: page.url, depth: depth - 1 });
        if (r) return r;
      } catch (_) {}
    }

    // Enlaces a reproductores dentro de la página: típico de las páginas de
    // "descarga" (cdn.*/download-N.php?id=…) y de wrappers intermedios.
    const inner = extractEmbeds(html, page.url)
      .filter((e) => e.url !== embedUrl && !visited.has(e.url))
      .slice(0, 3);
    for (const e of inner) {
      visited.add(e.url);
      try {
        // eslint-disable-next-line no-await-in-loop
        const r = await resolveEmbed(e.url, { referer: page.url, depth: depth - 1 });
        if (r) return r;
      } catch (_) {}
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Byse (reproductor con envelope AES-256-GCM; flujo cliente público)
// ---------------------------------------------------------------------------

function b64urlToBuf(s) {
  let v = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (v.length % 4) v += '=';
  return Buffer.from(v, 'base64');
}

function decryptBysePlayback(playback) {
  try {
    if (!playback || !Array.isArray(playback.key_parts) || !playback.key_parts.length) return null;
    const parts = playback.key_parts.map(b64urlToBuf);
    if (parts.some((p) => !p.length)) return null;
    const key = Buffer.concat(parts);
    const iv = b64urlToBuf(playback.iv);
    const payload = b64urlToBuf(playback.payload);
    if (key.length !== 32 || iv.length !== 12 || payload.length < 17) return null;
    const tag = payload.subarray(payload.length - 16);
    const ct = payload.subarray(0, payload.length - 16);
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    const pt = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    const data = JSON.parse(pt);
    return data && Array.isArray(data.sources) ? data : null;
  } catch (_) {
    return null;
  }
}

/**
 * Id de vídeo de Byse. El reproductor usa `/e/<id>` y las webs que lo incrustan
 * sueltan también `/d/<id>` (la ficha del archivo, mismo backend) y `/v/<id>`.
 */
function byseVideoId(u) {
  const m = String(u || '').match(/^https?:\/\/[^/?#]+\/(?:e|d|v)\/([A-Za-z0-9_-]{4,128})(?:[/?#]|$)/i);
  return m ? m[1] : null;
}

async function fetchByseJson(url, referer, extra) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 10000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json', Referer: referer || url, ...(extra || {}) },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const t = await res.text();
    try { return JSON.parse(t); } catch (_) { return null; }
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function bysePairs(decoded, base) {
  return ((decoded && decoded.sources) || [])
    .map((s) => ({
      url: absoluteUrl(s && (s.url || s.file || s.src), base),
      label: (s && (s.label || s.quality || s.name)) || '',
    }))
    .filter((p) => p.url && isHlsUrl(p.url));
}

async function resolveByse(embedUrl, referer) {
  const id = byseVideoId(embedUrl);
  const origin = originOf(embedUrl);
  if (!id || !origin) return null;

  // API directa (frontend clásico)
  const direct = await fetchByseJson(`${origin}/api/videos/${encodeURIComponent(id)}/`, referer, { 'X-Requested-With': 'XMLHttpRequest' });
  if (direct && direct.playback) {
    const dec = decryptBysePlayback(direct.playback);
    const pairs = bysePairs(dec, embedUrl);
    const best = pickBest(pairs.map((p) => p.url));
    if (best) {
      const lab = pairs.find((p) => p.url === best);
      const lq = lab && labelQuality(lab.label);
      return { url: best, quality: lq || qualityFromUrl(best), headers: headersFor(embedUrl, origin + '/'), subtitles: [] };
    }
  }

  // Frontend nuevo: details -> frame -> playback
  const details = await fetchByseJson(`${origin}/api/videos/${encodeURIComponent(id)}/embed/details`, referer);
  const frame = details && absoluteUrl(details.embed_frame_url, `${origin}/`);
  const frameId = frame && byseVideoId(frame);
  const frameOrigin = frame && originOf(frame);
  if (!frame || !frameId || !frameOrigin) return null;
  const pb = await fetchByseJson(`${frameOrigin}/api/videos/${encodeURIComponent(frameId)}/embed/playback`, frame, { 'X-Embed-Parent': embedUrl });
  const dec = pb && decryptBysePlayback(pb.playback);
  const pairs = bysePairs(dec, frame);
  const best = pickBest(pairs.map((p) => p.url));
  if (!best) return null;
  const lab = pairs.find((p) => p.url === best);
  const lq = lab && labelQuality(lab.label);
  return { url: best, quality: lq || qualityFromUrl(best), headers: headersFor(frame, frameOrigin + '/'), subtitles: [] };
}

// ---------------------------------------------------------------------------
// Despacho
// ---------------------------------------------------------------------------

function classify(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return 'generic';
  if (SKIP_MP4_HOSTS.test(h)) return 'skip';
  if (FILEMOON_HOSTS.test(h)) return 'filemoon';
  if (VIDARA_HOSTS.test(h)) return 'vidara';
  if (VIDHIDE_HOSTS.test(h)) return 'vidhide';
  if (STREAMWISH_HOSTS.test(h)) return 'streamwish';
  if (PACKED_HOSTS.test(h)) return 'packed';
  if (LULU_HOSTS.test(h)) return 'lulu';
  if (VOE_HOSTS.test(h)) return 'voe';
  if (OKRU_HOSTS.test(h)) return 'okru';
  if (BYSE_HOSTS.test(h)) return 'byse';
  return 'generic';
}

const SERVER_RANK = { filemoon: 0, vidhide: 1, streamwish: 2, packed: 3, vidara: 4, lulu: 5, byse: 6, voe: 7, okru: 8, generic: 9 };

/**
 * Resuelve UN embed a HLS. Devuelve { url, quality, headers, subtitles, server }
 * o null. Nunca rechaza.
 */
async function resolveEmbed(embedUrl, opts = {}) {
  const { referer = '', depth = 1, serverHint = '', trace = null } = opts;
  try {
    const url = String(embedUrl || '').trim();
    if (!url || !/^https?:\/\//i.test(url)) return null;
    if (isHlsUrl(url)) {
      return { url, quality: qualityFromUrl(url), headers: headersFor(url, referer), subtitles: [], server: serverHint || prettyServer(url) };
    }
    const host = hostOf(url);
    const kind = classify(host);
    if (trace) { trace.host = host; trace.kind = kind; }

    // Wrapper con la URL real dentro del path (embedshortener y similares)
    const inner = unwrapBase64Embed(url);
    if (inner && depth > 0) {
      if (trace) trace.unwrapped = inner;
      // serverHint vacío: que etiquete el servidor real (OK.ru, Voe…), no el wrapper
      const deep = await resolveEmbed(inner, {
        referer, depth: depth - 1, serverHint: '', trace,
      });
      if (deep) return deep;
    }

    if (kind === 'skip') {
      if (trace) trace.reason = 'host descartado';
      return null;
    }

    let r = null;
    if (kind === 'filemoon') r = await resolveFilemoon(url, referer);
    else if (kind === 'vidhide') r = await resolveVidhide(url, referer);
    else if (kind === 'streamwish') r = await resolveStreamwish(url, referer);
    else if (kind === 'packed') r = await resolvePackedHls(url, referer, 'PackedHLS');
    else if (kind === 'lulu') r = await resolveLulu(url, referer);
    else if (kind === 'voe') r = await resolveVoeScan(url, referer);
    else if (kind === 'okru') r = await resolveOkruScan(url, referer);
    else if (kind === 'vidara') r = await resolveVidara(url, referer);
    else if (kind === 'byse') r = await resolveByse(url, referer);
    else r = await resolveGeneric(url, referer, depth);

    if (!r || !isHlsUrl(r.url)) {
      if (trace) trace.reason = 'sin .m3u8 en el embed';
      return null;
    }
    if (trace) { trace.ok = true; trace.media = r.url; }
    return { ...r, server: serverHint || prettyServer(url), kind };
  } catch (e) {
    if (trace) trace.error = e.message;
    return null;
  }
}

/**
 * Vidara (`vidara.so/e/<code>`). El reproductor pide el vídeo con
 * `POST /api/stream {filecode, device, codecs}` y responde
 * `{ streaming_url: ".../master.m3u8?token=…", subtitles }`.
 * La página deja además un espejo en `var MIRROR = "https://…"`.
 */
function vidaraCode(embedUrl) {
  const u = String(embedUrl || '');
  const m = /\/e\/([A-Za-z0-9_-]{4,64})(?:[/?#]|$)/.exec(u) || /[?&]filecode=([A-Za-z0-9_-]{4,64})/.exec(u);
  return m ? m[1] : null;
}

async function resolveVidara(embedUrl, referer) {
  const code = vidaraCode(embedUrl);
  const origin = originOf(embedUrl);
  if (!code || !origin) return null;

  let mirror = '';
  try {
    const page = await getPage(embedUrl, { referer, timeoutMs: 12000 });
    const m = /MIRROR\s*=\s*['"](https?:\/\/[^'"]+)['"]/i.exec(page.body || '');
    if (m) mirror = String(m[1]).replace(/\/+$/, '');
  } catch (_) {}

  for (const base of [...new Set([origin, mirror].filter(Boolean))]) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 12000);
    try {
      const res = await fetch(`${base}/api/stream`, {
        method: 'POST',
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: base,
          Referer: embedUrl,
        },
        body: JSON.stringify({ filecode: code, device: 'desktop', codecs: {} }),
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      if (!json) continue;
      const raw = json.streaming_url || json.streamingUrl || json.url || json.src || '';
      const url = absoluteUrl(raw, `${base}/`);
      if (!url || !isHlsUrl(url)) continue;
      const subs = (Array.isArray(json.subtitles) ? json.subtitles : [])
        .map((t) => ({
          lang: String((t && (t.lang || t.language || t.label)) || 'spa').slice(0, 8),
          url: absoluteUrl(t && (t.url || t.file), `${base}/`),
        }))
        .filter((t) => t.url);
      return {
        url,
        quality: qualityFromUrl(url),
        headers: headersFor(embedUrl, `${base}/`),
        subtitles: toStremioSubs(subs, 'Vidara'),
      };
    } catch (_) {
      // prueba el siguiente origen
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

const VERIFY_DEFAULT = process.env.VERIFY_HLS !== '0';

/**
 * Resuelve una lista de embeds con concurrencia y presupuesto global.
 * Después verifica cada .m3u8 (playlist real) y mejora su calidad.
 * Siempre resuelve (nunca rechaza) con lo encontrado hasta el deadline.
 */
async function resolveEmbedList(embeds, opts = {}) {
  const {
    referer = '',
    concurrency = 3,
    budgetMs = 22000,
    serverHintFn = null,
    verify = VERIFY_DEFAULT,
    verifyBudgetMs = 9000,
    probe = false,
  } = opts;
  const all = (embeds || []).filter((e) => e && e.url);
  const blocked = all.filter((e) => isBlocked(hostOf(e.url)));
  const list = all.filter((e) => !isBlocked(hostOf(e.url))).slice(0, 10);
  if (!list.length) {
    return tagDiag([], {
      embeds: blocked.map((e) => ({
        url: e.url, host: hostOf(e.url), ok: false, reason: 'host bloqueado temporalmente',
      })),
    });
  }
  const traces = blocked.map((e) => ({
    url: e.url,
    host: hostOf(e.url),
    ok: false,
    reason: 'host bloqueado temporalmente',
  }));

  const t0 = Date.now();
  const deadline = t0 + budgetMs;
  // Prioriza familias con mejor tasa HLS
  const ranked = list.map((e) => ({ e, rank: SERVER_RANK[classify(hostOf(e.url))] ?? 9 }))
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.e);

  const out = [];
  let idx = 0;
  const workers = new Array(Math.max(1, Math.min(concurrency, ranked.length))).fill(0).map(async () => {
    while (idx < ranked.length && Date.now() < deadline) {
      const i = idx++;
      const item = ranked[i];
      const trace = { url: item.url, server: item.server || '' };
      traces.push(trace);
      const tItem = Date.now();
      try {
        // timeout por embed: un host lento no bloquea al resto
        // eslint-disable-next-line no-await-in-loop
        const r = await withTimeout(resolveEmbed(item.url, {
          referer: item.referer || referer,
          depth: 1,
          serverHint: (serverHintFn && serverHintFn(item)) || item.server || '',
          trace,
        }), 12000, 'embed').catch(() => null);
        // El idioma (Latino/Castellano/Sub) lo declara la web de origen: viaja
        // con el embed y se conserva al resolverlo.
        if (r) out.push(item.audio && !r.audio ? { ...r, audio: item.audio } : r);
      } catch (_) {}
      trace.ms = Date.now() - tItem;
      if (!trace.ok && !trace.error) trace.error = trace.reason || 'timeout o sin resultado';
      if (!trace.ok && probe && !trace.status) {
        // Solo en /debug: comprobar qué responde el embed (403, 404, HTML sin m3u8…)
        try {
          // eslint-disable-next-line no-await-in-loop
          const p = await withTimeout(getPage(item.url, { referer: item.referer || referer, timeoutMs: 8000 }), 9000, 'probe')
            .catch((e) => ({ error: e }));
          if (p && p.error) {
            trace.status = p.error.status || null;
            trace.probeError = p.error.message;
          } else if (p) {
            trace.status = p.status;
            trace.bytes = (p.body || '').length;
            trace.hasM3u8 = /\.m3u8/i.test(p.body || '');
            trace.finalUrl = p.url;
          }
        } catch (_) {}
      }
    }
  });
  await Promise.all(workers);

  // Dedupe por URL
  const seen = new Set();
  let items = out.filter((r) => r && isHlsUrl(r.url) && !seen.has(r.url) && (seen.add(r.url), true));

  // Verificación real + calidad del manifiesto (con su propio presupuesto)
  const canVerify = verify && items.length > 0 && (Date.now() - t0) < (budgetMs + verifyBudgetMs);
  if (canVerify) {
    const remain = Math.max(2500, budgetMs + verifyBudgetMs - (Date.now() - t0));
    const perItem = Math.max(2500, Math.min(7000, remain));
    const checks = await Promise.all(items.map((r) => verifyAndLabel(r, perItem).catch(() => ({ keep: true }))));
    items = items
      .map((r, i) => ({ r, c: checks[i] }))
      .filter((x) => x.c && x.c.keep !== false)
      .map((x) => (x.c.quality ? { ...x.r, quality: x.c.quality } : x.r));
  }

  // Orden: mejor calidad primero, luego familia de servidor
  items.sort((a, b) => (
    (qualityRank(b.quality) - qualityRank(a.quality))
    || ((SERVER_RANK[classify(hostOf(a.url))] ?? 9) - (SERVER_RANK[classify(hostOf(b.url))] ?? 9))
  ));
  return tagDiag(items, {
    embeds: traces.map((t) => ({
      url: t.url,
      host: t.host || hostOf(t.url),
      kind: t.kind || classify(hostOf(t.url)),
      ms: t.ms,
      ok: !!t.ok,
      status: t.status || null,
      bytes: t.bytes != null ? t.bytes : null,
      hasM3u8: t.hasM3u8 != null ? t.hasM3u8 : null,
      reason: t.ok ? null : (t.reason || t.error || null),
      probe: t.probeError || null,
    })),
  });
}

module.exports = {
  tryUnpack,
  unpackAll,
  unescapeJs,
  collectM3u8,
  collectFromAtob,
  collectFromMediaTags,
  scanTexts,
  wrapperRedirect,
  unwrapBase64Embed,
  isDeadPage,
  parseJwTracks,
  parsePlayerSources,
  labelQuality,
  toStremioSubs,
  langCode,
  iframeSrcs,
  fetchHeadText,
  parseHlsRenditions,
  renditionQuality,
  verifyAndLabel,
  heightToQuality,
  bandwidthToQuality,
  classify,
  resolveEmbed,
  resolveEmbedList,
  resolveFilemoon,
  resolveVidhide,
  resolveStreamwish,
  resolveLulu,
  resolveVoeScan,
  resolveOkruScan,
  resolveGeneric,
  resolveByse,
  resolveVidara,
  vidaraCode,
  SKIP_MP4_HOSTS,
};
