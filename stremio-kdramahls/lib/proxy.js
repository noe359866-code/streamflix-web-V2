'use strict';

/**
 * Proxies HTTP(S) "clásicos": `host:puerto` con usuario/contraseña.
 *
 * `PROXY_TEMPLATE` sirve para servicios que reciben la URL como parámetro
 * (`https://scraper.example/?url=…`). Los vendedores de IPs —proxy5, IPRoyal,
 * Webshare, Smartproxy, Bright Data…— funcionan de otra forma: te dan una
 * lista de `IP:puerto` con credenciales y hablas con ellos por HTTP `CONNECT`.
 *
 * Aquí se implementa ese cliente sin dependencias (Node no trae proxy para
 * `fetch`), con rotación y reintento:
 *
 *   PROXY_LIST='1.2.3.4:8080:user:pass,5.6.7.8:8080:user:pass'
 *   PROXY_API_URL='https://api.proxy5.net/api/iplist/…'   (lista dinámica)
 *   PROXY_API_KEY='Basic …'
 *
 * Cada petición sale por un proxy distinto (round-robin). Si uno devuelve
 * 403/429/5xx o un desafío de Cloudflare, se marca en cuarentena y se prueba
 * el siguiente; si no queda ninguno, `lib/http.js` cae a la IP del hosting.
 */

const http = require('http');
const net = require('net');
const tls = require('tls');
const zlib = require('zlib');
const { detectChallenge } = require('./blocklist');

const RAW_LIST = String(process.env.PROXY_LIST || '').trim();
const API_URL = String(process.env.PROXY_API_URL || '').trim();
const API_KEY = String(process.env.PROXY_API_KEY || '').trim();
const API_TTL = Number(process.env.PROXY_API_TTL_MS) || 600000;
const RETRIES = Math.max(0, Math.min(5, Number(process.env.PROXY_RETRIES) || 2));
const COOLDOWN = Math.max(10000, Number(process.env.PROXY_COOLDOWN_MS) || 120000);
const TIMEOUT = Math.max(3000, Math.min(60000, Number(process.env.PROXY_TIMEOUT_MS) || 15000));
const MAX_BODY = 4_000_000;
const BLOCK_STATUS = new Set([401, 403, 407, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

let parsed = parseList(RAW_LIST);
let apiFetchedAt = 0;
let apiError = '';
let cursor = 0;
const cooling = new Map(); // id -> ms hasta el que no se usa
const stats = { ok: 0, failed: 0, retries: 0, challenges: 0, lastError: '' };

/** Acepta los formatos habituales de los vendedores de proxies. */
function parseEntry(raw) {
  let s = String(raw || '').trim();
  if (!s || s.startsWith('#')) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ''); // http://, socks5://…
  s = s.replace(/\/+$/, '');

  let user = '';
  let pass = '';
  const at = s.lastIndexOf('@');
  if (at > 0) {
    const creds = s.slice(0, at);
    s = s.slice(at + 1);
    const j = creds.indexOf(':');
    if (j > 0) { user = creds.slice(0, j); pass = creds.slice(j + 1); }
    else user = creds;
  }

  const parts = s.split(':');
  const host = (parts[0] || '').trim();
  const port = Number(parts[1]);
  if (!host || !port) return null;
  if (!user && parts.length >= 3) {
    user = parts[2];
    pass = parts.slice(3).join(':');
  }
  return { host, port, user, pass, id: `${host}:${port}` };
}

function parseList(text) {
  const out = [];
  const seen = new Set();
  for (const piece of String(text || '').split(/[\s,;]+/)) {
    const p = parseEntry(piece);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

function configured() {
  return parsed.length > 0 || !!API_URL;
}

function alive(now = Date.now()) {
  return parsed.filter((p) => (cooling.get(p.id) || 0) <= now);
}

/** Siguiente proxy en rotación (round-robin), saltando los que están en cuarentena. */
function nextServer() {
  const list = alive();
  if (!list.length) {
    // Todos en cuarentena: se libera el más antiguo para no quedarse sin salida.
    const oldest = [...cooling.entries()].sort((a, b) => a[1] - b[1])[0];
    if (!oldest) return null;
    cooling.delete(oldest[0]);
  }
  const now = alive();
  if (!now.length) return null;
  cursor = (cursor + 1) % now.length;
  return now[cursor % now.length];
}

function markBad(p, why) {
  if (!p) return;
  cooling.set(p.id, Date.now() + COOLDOWN);
  stats.failed += 1;
  stats.lastError = `${p.id}: ${String(why || 'fallo').slice(0, 120)}`;
}

function markGood(p) {
  if (!p) return;
  cooling.delete(p.id);
  stats.ok += 1;
}

/**
 * Extrae proxy(s) de una respuesta de API. Se aceptan listas en texto y los
 * JSON habituales (`ip`/`host`/`server` + `port` + `username`/`password`), que
 * es lo que devuelven la mayoría de paneles.
 */
function extractFromApi(text) {
  const body = String(text || '').trim();
  const found = [];
  try {
    const json = JSON.parse(body);
    const walk = (node) => {
      if (!node) return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node === 'string') { found.push(node); return; }
      if (typeof node !== 'object') return;
      const host = node.ip || node.host || node.address || node.server || node.proxy || node.hostname;
      const port = node.port || node.proxy_port;
      const user = node.username || node.user || node.login;
      const pass = node.password || node.pass || node.pwd;
      if (host && port) {
        found.push(user ? `${host}:${port}:${user}:${pass || ''}` : `${host}:${port}`);
        return;
      }
      Object.values(node).forEach(walk);
    };
    walk(json);
  } catch (_) {
    // texto plano: una entrada por línea (o separadas por comas)
    for (const line of body.split(/[\r\n]+/)) found.push(line);
  }
  return found;
}

/** Refresca la lista desde la API (proxy5 y similares). */
async function refresh() {
  if (!API_URL) return false;
  if (Date.now() - apiFetchedAt < API_TTL && parsed.length) return true;
  try {
    const headers = { Accept: 'application/json, text/plain, */*' };
    if (API_KEY) headers.Authorization = /^(basic|bearer)\s/i.test(API_KEY) ? API_KEY : `Bearer ${API_KEY}`;
    const res = await fetch(API_URL, { headers, signal: AbortSignal.timeout(10000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`API HTTP ${res.status}`);
    const fromApi = parseList(extractFromApi(text).join('\n'));
    if (!fromApi.length) throw new Error('la API no devolvió proxies utilizables');
    parsed = fromApi;
    apiFetchedAt = Date.now();
    apiError = '';
    cooling.clear();
    return true;
  } catch (e) {
    apiError = (e && e.message) || 'error';
    stats.lastError = `api: ${apiError}`;
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * Túnel HTTP CONNECT
 * ------------------------------------------------------------------ */

function tunnel(proxy, target, { timeoutMs = TIMEOUT, signal } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(value);
    };
    const cleanup = () => {
      socket.removeListener('error', onError);
      socket.removeListener('timeout', onTimeout);
      socket.removeListener('close', onClose);
      if (signal && onAbort) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
    };
    const onError = (e) => finish(new Error(`proxy ${proxy.id}: ${e.message}`));
    const onTimeout = () => { socket.destroy(); finish(new Error(`proxy ${proxy.id}: timeout`)); };
    const onClose = () => finish(new Error(`proxy ${proxy.id}: conexión cerrada`));
    const onAbort = () => { socket.destroy(); finish(new Error('proxy: cancelado')); };

    if (signal) {
      if (signal.aborted) { socket.destroy(); finish(new Error('proxy: cancelado')); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    socket.setTimeout(timeoutMs);
    socket.on('error', onError);
    socket.on('timeout', onTimeout);
    socket.on('close', onClose);

    socket.once('connect', () => {
      const auth = proxy.user
        ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.user}:${proxy.pass || ''}`).toString('base64')}\r\n`
        : '';
      socket.write(
        `CONNECT ${target.host}:${target.port} HTTP/1.1\r\n`
        + `Host: ${target.host}:${target.port}\r\n`
        + auth
        + 'Proxy-Connection: keep-alive\r\n\r\n'
      );

      let buf = Buffer.alloc(0);
      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) {
          if (buf.length > 16384) { socket.destroy(); finish(new Error('proxy: respuesta CONNECT enorme')); }
          return;
        }
        socket.removeListener('data', onData);
        const head = buf.slice(0, end).toString('latin1');
        const status = Number((head.match(/^HTTP\/1\.[01]\s+(\d{3})/) || [])[1]);
        const rest = buf.slice(end + 4);
        if (status !== 200) {
          socket.destroy();
          finish(new Error(`proxy ${proxy.id}: CONNECT ${status || '?'}`));
          return;
        }
        socket.setTimeout(0);
        socket.removeListener('close', onClose);
        if (rest.length) { try { socket.unshift(rest); } catch (_) {} }
        finish(null, socket);
      };
      socket.on('data', onData);
    });
  });
}

function secure(socket, host, timeoutMs = TIMEOUT) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, servername: host }, () => {
      s.removeListener('error', onError);
      resolve(s);
    });
    const onError = (e) => reject(new Error(`TLS ${host}: ${e.message}`));
    s.once('error', onError);
    s.setTimeout(timeoutMs, () => { s.destroy(); reject(new Error(`TLS ${host}: timeout`)); });
  });
}

/**
 * Una petición HTTP/1.1 por el socket ya tunelizado.
 *
 * El socket ya está cifrado cuando el destino es HTTPS (`tls.connect` sobre el
 * túnel): se le pasa a `http.request` mediante un Agent propio, porque la
 * opción `createConnection` de las opciones se ignora con `agent: false`.
 */
function sendOver(socket, target, init, timeoutMs) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      const agent = new http.Agent({ keepAlive: false, maxSockets: 1 });
      agent.createConnection = (opts, cb) => cb(null, socket);
      req = http.request({
        method: init.method || 'GET',
        path: `${target.pathname}${target.search}`,
        headers: init.headers,
        host: target.hostname,
        port: Number(target.port) || (target.protocol === 'https:' ? 443 : 80),
        agent,
      });
    } catch (e) {
      reject(e);
      return;
    }
    const timer = setTimeout(() => {
      try { req.destroy(new Error('timeout')); } catch (_) {}
    }, timeoutMs);

    req.on('response', (res) => {
      const chunks = [];
      let size = 0;
      let done = false;
      const fail = (e) => { if (done) return; done = true; clearTimeout(timer); res.destroy(); reject(e); };
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) { fail(new Error(`respuesta demasiado grande (${size})`)); return; }
        chunks.push(chunk);
      });
      res.on('error', fail);
      res.on('end', () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode || 0, headers: res.headers, rawHeaders: res.rawHeaders, buf });
      });
    });
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    if (init.body) req.write(init.body);
    req.end();
  });
}

function decode(buf, encoding) {
  const enc = String(encoding || '').toLowerCase();
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf);
    if (enc === 'deflate') return zlib.inflateSync(buf);
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
  } catch (_) {}
  return buf;
}

function toHeaders(rawHeaders, setCookies) {
  const h = new Headers();
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const k = String(rawHeaders[i]);
    if (k.toLowerCase() === 'set-cookie') continue;
    try { h.append(k, String(rawHeaders[i + 1])); } catch (_) {}
  }
  for (const c of setCookies) {
    try { h.append('set-cookie', c); } catch (_) {}
  }
  return h;
}

function response(status, rawHeaders, buf, url, proxy) {
  const setCookies = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    if (String(rawHeaders[i]).toLowerCase() === 'set-cookie') setCookies.push(String(rawHeaders[i + 1]));
  }
  const headers = toHeaders(rawHeaders, setCookies);
  const text = decode(buf, headers.get('content-encoding')).toString('utf8');
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers,
    viaProxy: proxy.id,
    text: async () => text,
    body: { cancel: async () => {} },
  };
}

/** Petición completa (una sola, con los redirects que pida `init.redirect`). */
async function once(targetUrl, init = {}, proxy = null) {
  const p = proxy || nextServer();
  if (!p) throw new Error('proxy: no hay proxies configurados');

  let current = targetUrl;
  let method = String(init.method || 'GET').toUpperCase();
  let body = init.body || '';
  const follow = init.redirect === 'follow';
  const headers = { ...(init.headers || {}) };
  if (!Object.keys(headers).some((k) => /^accept-encoding$/i.test(k))) headers['Accept-Encoding'] = 'identity';

  for (let hop = 0; hop <= 5; hop++) {
    const target = new URL(current);
    const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
    const socket = await tunnel(p, { host: target.hostname, port }, { signal: init.signal, timeoutMs: init.timeoutMs || TIMEOUT });
    let stream = socket;
    if (target.protocol === 'https:') {
      stream = await secure(socket, target.hostname, init.timeoutMs || TIMEOUT);
    }
    const h = { ...headers, Host: target.host };
    if (body && method !== 'GET' && method !== 'HEAD') h['Content-Length'] = Buffer.byteLength(body);
    const res = await sendOver(stream, target, { method, headers: h, body }, init.timeoutMs || TIMEOUT);
    const location = res.headers.location;
    let out = response(res.status, res.rawHeaders, res.buf, current, p);

    if (follow && [301, 302, 303, 307, 308].includes(res.status) && location) {
      try { stream.destroy(); } catch (_) {}
      current = new URL(location, current).toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = '';
        delete headers['Content-Type'];
        delete headers['content-type'];
      }
      continue;
    }
    return out;
  }
  throw new Error(`proxy: demasiadas redirecciones en ${targetUrl}`);
}

/**
 * Petición con rotación + reintento. Rechaza si ningún proxy sirvió, para que
 * `lib/http.js` decida si cae a la IP del hosting.
 */
async function request(url, init = {}) {
  if (!configured()) throw new Error('proxy: sin configurar');
  await refresh();
  if (!parsed.length) throw new Error(`proxy: lista vacía${apiError ? ` (${apiError})` : ''}`);

  const attempts = Math.min(parsed.length, 1 + RETRIES);
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    const p = nextServer();
    if (!p) break;
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await once(url, init, p);
      const body = await res.text();
      const why = detectChallenge(res.status, body, res.headers);
      if (!res.ok && BLOCK_STATUS.has(res.status)) {
        stats.challenges += why ? 1 : 0;
        markBad(p, `HTTP ${res.status}${why ? ` · ${why}` : ''}`);
        lastErr = new Error(`proxy ${p.id}: HTTP ${res.status}`);
        if (i + 1 < attempts) stats.retries += 1;
        continue;
      }
      markGood(p);
      return {
        ...res,
        text: async () => body,
      };
    } catch (e) {
      markBad(p, (e && e.message) || 'error');
      lastErr = e;
      if (i + 1 < attempts) stats.retries += 1;
      if (init.signal && init.signal.aborted) break;
    }
  }
  throw lastErr || new Error('proxy: ningún proxy respondió');
}

function status() {
  const now = Date.now();
  return {
    configured: configured(),
    servers: parsed.length,
    cooling: [...cooling.values()].filter((t) => t > now).length,
    api: API_URL ? { set: true, ageSec: apiFetchedAt ? Math.round((now - apiFetchedAt) / 1000) : null, error: apiError || null } : { set: false },
    retries: RETRIES,
    stats: { ...stats },
  };
}

function _reset() {
  parsed = parseList(process.env.PROXY_LIST || RAW_LIST);
  cursor = 0;
  cooling.clear();
  apiFetchedAt = 0;
  apiError = '';
  for (const k of Object.keys(stats)) stats[k] = typeof stats[k] === 'string' ? '' : 0;
}

module.exports = {
  configured,
  request,
  once,
  refresh,
  nextServer,
  parseEntry,
  parseList,
  extractFromApi,
  tunnel,
  status,
  _reset,
};
