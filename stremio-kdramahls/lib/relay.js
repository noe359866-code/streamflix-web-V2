'use strict';

/**
 * Relay doméstico (IP residencial del usuario).
 *
 * Un servidor HTTP **no puede** originar tráfico desde la IP del cliente que
 * pide un stream: la conexión saliente se abre desde donde corre el proceso.
 * Lo que sí se puede es lo inverso: el addon (en BeamUp/Render, IP de
 * datacenter) deja los trabajos en una cola y un pequeño agente que el usuario
 * ejecuta en su casa (`relay-agent.js`) los recoge por *long-poll*, los ejecuta
 * desde su IP residencial y devuelve la respuesta. Para Cloudflare la petición
 * viene de una IP doméstica, que es justo lo que hace falta para DoramasYT y
 * compañía.
 *
 * Flujo:
 *
 *   addon ──(1) GET /relay/poll?token=…  ◄── agente  (espera hasta 25 s)
 *   addon ──(2) job {url, method, headers, body, redirect} ──► agente
 *   agente  (3) fetch desde la IP de casa
 *   agente ──(4) POST /relay/result {id, status, headers, body} ──► addon
 *   addon   (5) reconstruye la respuesta y sigue el pipeline normal
 *
 * Si el agente está apagado (o tarda más de `RELAY_TIMEOUT_MS`), se usa la IP
 * del hosting: comportamiento actual, sin romper nada.
 *
 * Variables de entorno:
 *   RELAY_TOKEN        secreto compartido (≥8 caracteres). Sin él, desactivado.
 *   RELAY_FALLBACK     `0` = si el relay falla, error en vez de IP del hosting.
 *   RELAY_TIMEOUT_MS   espera máxima por trabajo (defecto 15000).
 *   RELAY_MAX_JOBS     trabajos en vuelo antes de rechazar (defecto 64).
 */

const crypto = require('crypto');

const TOKEN = String(process.env.RELAY_TOKEN || '').trim();
const ENABLED = TOKEN.length >= 8;
const FALLBACK = process.env.RELAY_FALLBACK !== '0';
const TIMEOUT_MS = clamp(Number(process.env.RELAY_TIMEOUT_MS) || 15000, 1000, 60000);
const MAX_JOBS = clamp(Number(process.env.RELAY_MAX_JOBS) || 64, 1, 512);
const ONLINE_MS = 45000; // sin poll en este tiempo = agente caído
const MAX_AGENT_BODY = 4_000_000;

let seq = 0;
let lastSeen = 0;
let lastAgentIp = '';

const queue = []; // trabajos sin recoger
const pending = new Map(); // id -> { resolve, reject, timer, onAbort, signal }
const pollers = []; // long-polls esperando trabajo

const stats = { jobs: 0, ok: 0, failed: 0, fallbacks: 0, lastError: '' };

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function enabled() {
  return ENABLED;
}

function fallback() {
  return FALLBACK;
}

function online() {
  return ENABLED && lastSeen > 0 && Date.now() - lastSeen < ONLINE_MS;
}

/** Comparación en tiempo constante para no filtrar el token por timing. */
function checkToken(value) {
  const got = String(value || '');
  if (!ENABLED || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(TOKEN);
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

function relayError(kind, message) {
  const e = new Error(message);
  e.relay = true;
  e.relayKind = kind;
  return e;
}

/**
 * Registra un agente y espera un trabajo. Devuelve `null` si se agota `waitMs`
 * (el agente vuelve a preguntar: así se mantiene viva la conexión y se sabe
 * que sigue en línea).
 */
function poll(waitMs = 25000, agentIp = '') {
  lastSeen = Date.now();
  if (agentIp) lastAgentIp = String(agentIp);
  if (queue.length) return Promise.resolve(queue.shift());

  const ms = clamp(Number(waitMs) || 25000, 1000, 50000);
  return new Promise((resolve) => {
    const entry = { resolve: null, timer: null };
    entry.timer = setTimeout(() => {
      const i = pollers.indexOf(entry);
      if (i >= 0) pollers.splice(i, 1);
      resolve(null);
    }, ms);
    entry.resolve = (job) => {
      clearTimeout(entry.timer);
      resolve(job);
    };
    pollers.push(entry);
  });
}

function dropPending(id, err, payload) {
  const entry = pending.get(id);
  if (!entry) return false;
  pending.delete(id);
  clearTimeout(entry.timer);
  if (entry.signal && entry.onAbort) {
    try { entry.signal.removeEventListener('abort', entry.onAbort); } catch (_) {}
  }
  if (err) entry.reject(err);
  else entry.resolve(payload);
  return true;
}

/**
 * Encola una petición para que la ejecute el agente doméstico.
 *
 *   const res = await relay.request({ url, method, headers, body, redirect })
 *
 * Resuelve con un objeto tipo `Response` (`status`, `ok`, `url`, `headers`,
 * `text()`), igual que `fetch`, para que `lib/http.js` no distinga el camino.
 * Rechaza con `err.relay = true` y `err.relayKind`:
 *   `offline`   — no hay agente conectado (o lleva >45 s sin preguntar)
 *   `saturated` — demasiados trabajos en vuelo
 *   `timeout`   — el agente no contestó a tiempo
 *   `abort`     — el pipeline canceló (`signal`)
 *   `agent`     — el agente respondió con error (DNS, TLS, red…)
 */
function request(payload, opts = {}) {
  if (!ENABLED) return Promise.reject(relayError('offline', 'relay desactivado'));
  if (!online()) return Promise.reject(relayError('offline', 'relay: agente apagado'));
  if (queue.length + pending.size >= MAX_JOBS) {
    return Promise.reject(relayError('saturated', 'relay: cola llena'));
  }

  const { timeoutMs = TIMEOUT_MS, signal } = opts;
  const id = `j${++seq}`;
  const job = {
    id,
    at: Date.now(),
    url: String(payload.url || ''),
    method: String(payload.method || 'GET').toUpperCase(),
    headers: payload.headers || {},
    body: payload.body == null ? '' : String(payload.body),
    redirect: payload.redirect === 'follow' ? 'follow' : 'manual',
    timeoutMs: clamp(Number(payload.timeoutMs) || timeoutMs, 1000, 60000),
  };
  stats.jobs += 1;

  return new Promise((resolve, reject) => {
    const entry = { resolve, reject, timer: null, signal: null, onAbort: null };

    entry.timer = setTimeout(() => {
      const i = queue.indexOf(job);
      if (i >= 0) queue.splice(i, 1);
      stats.failed += 1;
      stats.lastError = 'timeout';
      dropPending(id, relayError('timeout', 'relay: sin respuesta del agente'));
    }, job.timeoutMs + 1500);

    if (signal) {
      if (signal.aborted) {
        clearTimeout(entry.timer);
        stats.failed += 1;
        reject(relayError('abort', 'relay: cancelado'));
        return;
      }
      entry.signal = signal;
      entry.onAbort = () => {
        const i = queue.indexOf(job);
        if (i >= 0) queue.splice(i, 1);
        stats.failed += 1;
        dropPending(id, relayError('abort', 'relay: cancelado'));
      };
      try { signal.addEventListener('abort', entry.onAbort, { once: true }); } catch (_) {}
    }

    pending.set(id, entry);
    const waiter = pollers.shift();
    if (waiter) waiter.resolve(job);
    else queue.push(job);
  });
}

/** El agente entrega el resultado de un trabajo. */
function deliver(id, payload = {}) {
  const entry = pending.get(String(id || ''));
  if (!entry) return false;
  const status = Number(payload.status) || 0;
  if (payload.error) {
    stats.failed += 1;
    stats.lastError = String(payload.error).slice(0, 200);
    dropPending(id, relayError('agent', `agente: ${payload.error}`));
    return true;
  }
  stats.ok += 1;
  dropPending(id, null, toResponse({
    id,
    status,
    url: String(payload.url || ''),
    headers: Array.isArray(payload.headers) ? payload.headers.slice(0, 80) : [],
    body: typeof payload.body === 'string'
      ? payload.body.slice(0, MAX_AGENT_BODY)
      : '',
    contentType: String(payload.contentType || '').toLowerCase(),
  }));
  return true;
}

/**
 * Convierte lo que devolvió el agente en algo que `lib/http.js` pueda usar
 * igual que un `Response` de fetch (status, ok, url, headers, text, body).
 */
function toResponse(payload = {}) {
  const headers = new Headers();
  for (const pair of payload.headers || []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    try { headers.append(String(pair[0]), String(pair[1])); } catch (_) {}
  }
  let ctype = '';
  try { ctype = String(headers.get('content-type') || '').toLowerCase(); } catch (_) {}
  const status = Number(payload.status) || 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    url: String(payload.url || ''),
    headers,
    viaRelay: true,
    contentType: ctype || payload.contentType || '',
    text: async () => String(payload.body || ''),
    body: { cancel: async () => {} },
  };
}

function noteFallback(reason) {
  stats.fallbacks += 1;
  stats.lastError = String(reason || '').slice(0, 200);
}

function status() {
  const now = Date.now();
  return {
    enabled: ENABLED,
    online: online(),
    agentIp: lastAgentIp || null,
    lastSeenAgo: lastSeen ? Math.round((now - lastSeen) / 1000) : null,
    pending: pending.size,
    queued: queue.length,
    waitingAgents: pollers.length,
    fallback: FALLBACK,
    timeoutMs: TIMEOUT_MS,
    stats: { ...stats },
  };
}

/** Solo para tests: deja el módulo como recién cargado. */
function _reset() {
  for (const id of [...pending.keys()]) dropPending(id, relayError('abort', 'reset'));
  queue.length = 0;
  for (const p of pollers.splice(0, pollers.length)) {
    clearTimeout(p.timer);
    p.resolve(null);
  }
  lastSeen = 0;
  lastAgentIp = '';
  seq = 0;
  for (const k of Object.keys(stats)) stats[k] = k === 'lastError' ? '' : 0;
}

module.exports = {
  enabled,
  online,
  fallback,
  checkToken,
  poll,
  request,
  deliver,
  toResponse,
  noteFallback,
  status,
  relayError,
  _reset,
  TIMEOUT_MS,
  ONLINE_MS,
  MAX_AGENT_BODY,
};
