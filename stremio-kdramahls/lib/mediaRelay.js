'use strict';

/**
 * Relay de streams HLS/MP4 para Stremio (v3.11.0).
 *
 * En vez de entregar el .m3u8 crudo con `proxyHeaders`, el addon entrega una
 * URL FIRMADA de este mismo servidor (`/relay.m3u8?t=…`). El relay:
 *
 *   1. abre el manifiesto/segmento con las cabeceras que pide el origen
 *      (Referer/Origin/User-Agent), usando el proxy saliente ya instalado;
 *   2. reescribe TODAS las URIs del playlist (variantes, segmentos, claves,
 *      mapas) para que vuelvan a pasar por el relay;
 *   3. reenvía segmentos y MP4 con Range/206 sin bufferear el vídeo;
 *   4. bloquea SSRF y solo acepta tokens HMAC generados por el propio addon.
 *
 * No es un proxy abierto: sin token válido (o con token caducado/manipulado)
 * responde 400. El `target` va dentro del token, firmado con un secreto de
 * proceso o `HYDRA_RELAY_SECRET`; las credenciales del proxy NO aparecen aquí.
 *
 * Variables:
 *   HYDRA_RELAY=0            desactiva el relay (vuelve a proxyHeaders)
 *   HYDRA_RELAY_VIDEO=1      también relay de MP4/MKV/WebM directos
 *   HYDRA_RELAY_SECRET       secreto HMAC estable entre reinicios
 *   HYDRA_RELAY_TTL          ms de vida del token (6 h por defecto)
 *   HYDRA_RELAY_TIMEOUT      ms por petición al origen (20 s)
 */

const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { isSafeUrl } = require('./safeUrl');
const { currentBase } = require('./publicBase');
const { isHlsLikeUrl, redactSecrets, log } = require('./util');

const TRUE_RE = /^(1|true|si|sí|yes|on)$/i;
const FALSE_RE = /^(0|false|no|off)$/i;
const SECRET_SOURCE = process.env.HYDRA_RELAY_SECRET ? 'env' : 'ephemeral';
const SECRET = process.env.HYDRA_RELAY_SECRET
  ? Buffer.from(String(process.env.HYDRA_RELAY_SECRET))
  : crypto.randomBytes(32);
const TTL_MS = Number(process.env.HYDRA_RELAY_TTL) || 6 * 60 * 60 * 1000;
const TIMEOUT_MS = Number(process.env.HYDRA_RELAY_TIMEOUT) || 20000;
const MAX_TOKEN = 4096;
const MAX_MANIFEST = 2_000_000;
const MAX_REDIRECTS = 3;

const ALLOWED_HEADERS = [
  'User-Agent', 'Referer', 'Origin', 'Accept', 'Accept-Language', 'Cookie',
];
const REQUEST_HEADERS = [
  ['range', 'Range'], ['accept', 'Accept'], ['accept-language', 'Accept-Language'],
  ['if-none-match', 'If-None-Match'], ['if-modified-since', 'If-Modified-Since'],
];
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, Accept-Language, If-None-Match, If-Modified-Since',
  'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag, Last-Modified',
};
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function relayEnabled() {
  const raw = String(process.env.HYDRA_RELAY ?? '').trim();
  if (!raw) return true;
  return !FALSE_RE.test(raw);
}

function videoRelayEnabled() {
  return TRUE_RE.test(String(process.env.HYDRA_RELAY_VIDEO || '').trim());
}

function relayStatus() {
  return {
    enabled: relayEnabled(),
    video: videoRelayEnabled(),
    ttlMs: TTL_MS,
    secret: SECRET_SOURCE,
  };
}

function cleanHeaders(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const name of ALLOWED_HEADERS) {
    const value = input[name] ?? input[name.toLowerCase()];
    if (typeof value === 'string' && value && value.length <= 512) out[name] = value;
  }
  return out;
}

/** `allowPrivate` es SOLO para tests con servidores locales. */
function isSafeTarget(input, opts = {}) {
  try {
    const u = new URL(String(input || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return opts.allowPrivate ? true : isSafeUrl(u.toString());
  } catch (_) {
    return false;
  }
}

function encodePayload(data) {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}

function sign(data) {
  const payload = encodePayload(data);
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token, opts = {}) {
  const raw = String(token || '');
  if (!raw || raw.length > MAX_TOKEN) return null;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length) return null;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || data.v !== 1 || !data.u || !isSafeTarget(data.u, opts)) return null;
    if (data.e && Date.now() > Number(data.e)) return null;
    data.h = cleanHeaders(data.h);
    data.r = Number(data.r) || 0;
    return data;
  } catch (_) {
    return null;
  }
}

function isRelayUrl(input) {
  try {
    const u = new URL(String(input || ''));
    return /^\/relay(?:\.|\/|$)/.test(u.pathname) && u.searchParams.has('t');
  } catch (_) {
    return false;
  }
}

function relayPath(target) {
  try {
    const p = new URL(target).pathname.toLowerCase();
    const m = p.match(/\.(m3u8|mp4|m4v|mkv|webm|mov|ts|m4s|aac|mp3|vtt|srt)$/);
    if (m) return `/relay.${m[1]}`;
  } catch (_) { /* fallback */ }
  return '/relay.m3u8';
}

/**
 * URL absoluta del relay para un target. Si el relay está apagado, el target
 * no es seguro o ya es una URL del relay, se devuelve tal cual.
 */
function relayUrl(target, headers = {}, base = currentBase(), opts = {}) {
  if (!relayEnabled() || !target) return target;
  if (isRelayUrl(target)) return target;
  if (!isSafeTarget(target, opts)) return target;
  const token = sign({
    v: 1,
    u: String(target),
    h: cleanHeaders(headers),
    e: Date.now() + (Number(opts.ttlMs) || TTL_MS),
    r: 0,
  });
  const root = String(base || currentBase()).replace(/\/+$/, '');
  return `${root}${relayPath(target)}?t=${encodeURIComponent(token)}`;
}

function resolveMediaUrl(uri, baseUrl, opts = {}) {
  try {
    const u = new URL(String(uri).trim(), baseUrl);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return '';
    return isSafeTarget(u.toString(), opts) ? u.toString() : '';
  } catch (_) {
    return '';
  }
}

/** Reescribe URIs de un playlist HLS (líneas sueltas y atributos URI="…"). */
function rewritePlaylist(text, target, headers = {}, base = currentBase(), opts = {}) {
  let baseUrl;
  try { baseUrl = new URL(target); } catch (_) { return String(text); }
  const original = String(text);
  const lines = original.split(/\r?\n/);
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI=(["'])([^"']+)\1/gi, (full, quote, uri) => {
        const abs = resolveMediaUrl(uri, baseUrl, opts);
        if (!abs) return full;
        return `URI=${quote}${relayUrl(abs, headers, base, opts)}${quote}`;
      });
    }
    const abs = resolveMediaUrl(trimmed, baseUrl, opts);
    return abs ? relayUrl(abs, headers, base, opts) : line;
  });
  const trailing = /\r?\n$/.test(original) ? '\n' : '';
  return out.join('\n') + trailing;
}

function guessType(target) {
  try {
    const p = new URL(target).pathname.toLowerCase();
    if (/\.m3u8$/.test(p)) return 'application/vnd.apple.mpegurl; charset=utf-8';
    if (/\.ts$/.test(p)) return 'video/mp2t';
    if (/\.m4s$/.test(p)) return 'video/iso.segment';
    if (/\.mp4$/.test(p)) return 'video/mp4';
    if (/\.webm$/.test(p)) return 'video/webm';
    if (/\.mkv$/.test(p)) return 'video/x-matroska';
    if (/\.(?:vtt|srt)$/.test(p)) return 'text/plain; charset=utf-8';
  } catch (_) { /* fallback */ }
  return 'application/octet-stream';
}

function isManifest(target, contentType = '') {
  return /\.m3u8(?:[?#]|$)/i.test(target)
    || isHlsLikeUrl(target)
    || /mpegurl|m3u8/i.test(String(contentType || ''));
}

function copyHeaders(upstream, out, { compressed }) {
  const names = compressed
    ? ['accept-ranges', 'etag', 'last-modified', 'cache-control', 'expires']
    : ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'cache-control', 'expires'];
  for (const name of names) {
    const value = upstream.headers.get(name);
    if (value) out[name] = value;
  }
}

/**
 * Maneja /relay*. Debe llamarse ANTES del router del SDK.
 * `opts.allowPrivate` solo se usa en tests con origenes 127.0.0.1.
 */
async function handleRelay(req, res, urlObj, opts = {}) {
  for (const [name, value] of Object.entries(CORS_HEADERS)) res.setHeader(name, value);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('solo GET/HEAD');
    return;
  }

  const data = verifyToken(urlObj.searchParams.get('t'), opts);
  if (!data) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('token de relay invalido o caducado');
    return;
  }

  const target = data.u;
  const base = String(opts.base || currentBase()).replace(/\/+$/, '');
  const manifestByUrl = isManifest(target);
  const headers = cleanHeaders(data.h);
  if (!headers['User-Agent']) headers['User-Agent'] = 'Mozilla/5.0';
  if (manifestByUrl) {
    headers.Accept = 'application/vnd.apple.mpegurl, application/x-mpegURL, */*';
  } else {
    for (const [from, to] of REQUEST_HEADERS) {
      const value = req.headers[from];
      if (typeof value === 'string' && value) headers[to] = value.slice(0, 512);
    }
    if (!headers.Accept) headers.Accept = '*/*';
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, TIMEOUT_MS);
  const onClose = () => { if (!res.writableEnded) { try { ctrl.abort(); } catch (_) {} } };
  const cleanup = () => { clearTimeout(timer); res.off('close', onClose); };
  res.on('close', onClose);
  res.on('finish', cleanup);

  let upstream;
  try {
    // GET siempre: para reescribir el playlist necesitamos el cuerpo incluso
    // si el cliente pidió HEAD. Los segmentos se pipean sin buffer.
    upstream = await fetch(target, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: ctrl.signal,
    });
  } catch (e) {
    cleanup();
    log('relay', 'error', redactSecrets(e.message));
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`relay: ${redactSecrets(e.message)}`);
    } else {
      res.destroy();
    }
    return;
  }

  const status = upstream.status || 502;
  if (REDIRECTS.has(status)) {
    cleanup();
    const location = upstream.headers.get('location');
    const abs = location ? resolveMediaUrl(location, new URL(target), opts) : '';
    if (!abs || data.r >= MAX_REDIRECTS) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('redireccion no permitida');
      return;
    }
    const next = sign({
      v: 1, u: abs, h: data.h, e: Date.now() + TTL_MS, r: data.r + 1,
    });
    res.writeHead(307, {
      Location: `${base}${relayPath(abs)}?t=${encodeURIComponent(next)}`,
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  const contentType = upstream.headers.get('content-type') || '';
  const manifest = manifestByUrl || /mpegurl|m3u8/i.test(contentType);
  const compressed = !!upstream.headers.get('content-encoding');
  const outHeaders = { ...CORS_HEADERS };
  copyHeaders(upstream, outHeaders, { compressed });

  if (manifest) {
    delete outHeaders['content-length'];
    delete outHeaders['content-range'];
    outHeaders['content-type'] = guessType(target);
    const declared = Number(upstream.headers.get('content-length')) || 0;
    if (declared > MAX_MANIFEST) {
      cleanup();
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('manifiesto demasiado grande');
      return;
    }
    let body = '';
    try { body = await upstream.text(); } catch (e) {
      cleanup();
      log('relay', 'manifiesto', redactSecrets(e.message));
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('no se pudo leer el manifiesto');
      return;
    }
    const rewritten = req.method === 'HEAD'
      ? ''
      : rewritePlaylist(body, target, data.h, base, opts);
    if (req.method !== 'HEAD') outHeaders['content-length'] = String(Buffer.byteLength(rewritten));
    cleanup();
    res.writeHead(status, outHeaders);
    res.end(req.method === 'HEAD' ? undefined : rewritten);
    return;
  }

  if (!outHeaders['content-type']) outHeaders['content-type'] = contentType || guessType(target);
  cleanup();
  res.writeHead(status, outHeaders);
  if (req.method === 'HEAD' || !upstream.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(upstream.body);
  nodeStream.on('error', () => { try { res.destroy(); } catch (_) {} });
  nodeStream.pipe(res);
}

module.exports = {
  relayEnabled,
  videoRelayEnabled,
  relayStatus,
  relayUrl,
  isRelayUrl,
  verifyToken,
  rewritePlaylist,
  handleRelay,
};
