'use strict';

/**
 * Lista negra temporal de hosts.
 *
 * Varias webs de doramas (y sobre todo sus reproductores) están detrás de
 * Cloudflare: desde una IP de datacenter responden un desafío de 1–2 KB, un
 * 403 o un 429. Reintentar en cada episodio solo gasta el presupuesto de
 * tiempo, así que cuando se detecta el bloqueo el host se aparca unos minutos
 * y el pipeline ni lo intenta (queda anotado en `/debug`).
 */

const { hostOf } = require('./util');

const BLOCK_MS = Number(process.env.BLOCK_MS || 20 * 60 * 1000); // 20 min
const MAX_ENTRIES = 500;

const blocked = new Map(); // host -> { until, status, why, hits }

function isBlocked(host) {
  const h = String(host || '').toLowerCase();
  const hit = blocked.get(h);
  if (!hit) return false;
  if (hit.until <= Date.now()) {
    blocked.delete(h);
    return false;
  }
  hit.hits += 1;
  return true;
}

function blockHost(host, opts = {}) {
  const h = String(host || '').toLowerCase();
  if (!h) return;
  if (!blocked.has(h) && blocked.size >= MAX_ENTRIES) {
    // Purga el más antiguo
    const oldest = [...blocked.entries()].sort((a, b) => a[1].until - b[1].until)[0];
    if (oldest) blocked.delete(oldest[0]);
  }
  blocked.set(h, {
    until: Date.now() + (opts.ms || BLOCK_MS),
    status: opts.status || null,
    why: opts.why || 'bloqueado',
    hits: (blocked.get(h) && blocked.get(h).hits) || 0,
  });
}

function unblockHost(host) {
  blocked.delete(String(host || '').toLowerCase());
}

/** Hosts aparcados ahora mismo (para /health y /debug). */
function blockedHosts() {
  const now = Date.now();
  return [...blocked.entries()]
    .filter(([, v]) => v.until > now)
    .map(([host, v]) => ({ host, why: v.why, status: v.status, seconds: Math.round((v.until - now) / 1000) }));
}

/**
 * ¿La respuesta es un desafío/bloqueo en vez de contenido?
 * Conservador: solo páginas pequeñas o cabeceras inequívocas de Cloudflare.
 */
function detectChallenge(status, body, headers) {
  if (status === 401 || status === 403) return 'http-' + status;
  if (status === 429) return 'http-429';
  const s = String(body || '');
  if (s.length > 60_000) return null;
  if (/just a moment|attention required|checking your browser|enable javascript and cookies|challenge-platform|cf_chl_|cf-browser-verification|cf-mitigated/i.test(s)) {
    return 'cloudflare-challenge';
  }
  // Páginas de error de Cloudflare (1020 = firewall, 1015 = rate limit…)
  if (/error\s*(?:10[0-9]{2}|5\d{2})|ray id:|cf-error-details|access denied/i.test(s) && s.length < 8000) {
    return 'cloudflare-block';
  }
  // Captcha explícito, pero nunca en respuestas JSON/JS de la propia web
  if (s.length < 3000 && !/^\s*[[{]/.test(s) && /(verify you are human|complete the captcha|unusual traffic)/i.test(s)) {
    return 'captcha';
  }
  return null;
}

module.exports = {
  isBlocked,
  blockHost,
  unblockHost,
  blockedHosts,
  detectChallenge,
  BLOCK_MS,
  _reset: () => blocked.clear(),
};
