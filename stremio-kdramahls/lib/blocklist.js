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

// Hosts de metadatos: si responden 403 (p. ej. TMDB sin clave) NO se bloquean,
// porque solo afectarían a los alias de título y no al scraping de vídeo.
const NEVER_BLOCK = /(themoviedb\.org|imdb\.com|cinemeta|strem\.io|omdbapi|trakt\.tv|wikipedia\.org)/i;

function exempt(host) {
  return NEVER_BLOCK.test(String(host || ''));
}
const MAX_ENTRIES = 500;

const blocked = new Map(); // host -> { until, status, why, hits }

function isBlocked(host) {
  const h = String(host || '').toLowerCase();
  if (exempt(h)) return false;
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
  if (!h || exempt(h)) return;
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
  const small = s.length < 25_000;
  // Ojo: Cloudflare inyecta /cdn-cgi/challenge-platform/ en TODAS las páginas,
  // así que "challenge-platform" por sí solo no significa nada. Solo cuentan
  // las páginas de interstitial, que son pequeñas.
  if (small && /just a moment\.\.\.|attention required!|checking your browser|enable javascript and cookies to continue|cf-browser-verification|cf_chl_opt/i.test(s)) {
    return 'cloudflare-challenge';
  }
  if (small && /cf-error-details|error\s*10[0-9]{2}\b/i.test(s) && /cloudflare|ray id/i.test(s)) {
    return 'cloudflare-block';
  }
  if (small && !/^\s*[[{]/.test(s) && /(verify you are human|complete the captcha|unusual traffic from your)/i.test(s)) {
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
