'use strict';

/**
 * Validación anti-SSRF compartida por `/extract` y el scraper de embeds.
 * Solo se siguen hosts HTTP(S) públicos: ni localhost, ni IPs privadas,
 * ni metadatos de cloud, ni esquemas `javascript:`/`data:`/`file:`.
 */

const net = require('node:net');

function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === 'metadata.google.internal' || h === '169.254.169.254') return true;
  if (net.isIP(h)) {
    if (h === '::1' || /^f[cd][0-9a-f]*:/i.test(h) || /^fe[89ab][0-9a-f]:/i.test(h)) return true;
    if (h.includes('::ffff:127.') || h.includes('::ffff:10.') || h.includes('::ffff:192.168.')) return true;
    const p = h.split('.').map(Number);
    if (p.length === 4 && p.every((x) => Number.isFinite(x))) {
      if (p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224) return true;
      if (p[0] === 169 && p[1] === 254) return true;
      if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
      if (p[0] === 192 && p[1] === 168) return true;
      if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
      if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
    }
  }
  return false;
}

function isSafeUrl(input) {
  try {
    const u = new URL(String(input || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return !isPrivateHost(u.hostname);
  } catch (_) {
    return false;
  }
}

module.exports = { isPrivateHost, isSafeUrl };
