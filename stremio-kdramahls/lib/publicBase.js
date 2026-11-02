'use strict';

/**
 * URL pública del addon, compartida por server.js, addon.js y el relay.
 *
 * BeamUp/Dokku entrega a veces el nombre INTERNO del contenedor en `host` o
 * `x-forwarded-host`. `baseUrl(req)` lo normaliza; `withRequestBase()` guarda
 * ese valor en un AsyncLocalStorage para que `toStream()` pueda generar URLs
 * absolutas del relay DENTRO de la petición que está respondiendo Stremio.
 */

const { AsyncLocalStorage } = require('node:async_hooks');

const PORT = Number(process.env.PORT || 7000);
const store = new AsyncLocalStorage();

function firstHeader(value) {
  return String(value || '').split(',')[0].trim();
}

function isLocalHost(h) {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(String(h || ''));
}

function isPublicHost(host) {
  return !!host && host.includes('.')
    && !isLocalHost(host);
}

function beamupSuffix() {
  return String(process.env.BEAMUP_PUBLIC_SUFFIX || 'baby-beamup.club')
    .trim().replace(/^\.+/, '');
}

function withPublicSuffix(host) {
  const h = String(host || '');
  const suffix = beamupSuffix();
  if (!h || isLocalHost(h) || h.includes('.') || !suffix) return h;
  const m = /^(.+?)(:\d+)$/.exec(h);
  return m ? `${m[1]}.${suffix}${m[2]}` : `${h}.${suffix}`;
}

function configuredBase() {
  const raw = String(process.env.PUBLIC_BASE_URL || process.env.ADDON_BASE_URL || '')
    .trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (!isLocalHost(u.hostname) && !u.hostname.includes('.')) {
      u.hostname = withPublicSuffix(u.hostname);
    }
    return u.toString().replace(/\/$/, '');
  } catch (_) {
    if (!raw.includes('://') && !raw.includes('.')) return `https://${withPublicSuffix(raw)}`;
    return raw;
  }
}

function fallbackBase() {
  return configuredBase() || `http://127.0.0.1:${PORT}`;
}

function baseUrl(req) {
  const configured = configuredBase();
  if (configured) return configured;

  const forwardedHost = firstHeader(req.headers['x-forwarded-host']);
  const directHost = firstHeader(req.headers.host);
  let host;
  if (isPublicHost(forwardedHost)) host = forwardedHost;
  else if (isPublicHost(directHost)) host = directHost;
  else host = withPublicSuffix(forwardedHost || directHost || `127.0.0.1:${PORT}`);

  const proto = firstHeader(req.headers['x-forwarded-proto'])
    || (isPublicHost(host) ? 'https' : 'http');
  return `${proto}://${host}`;
}

/** Ejecuta `fn` con la base pública de ESTA petición (async-safe). */
function withRequestBase(base, fn) {
  return store.run(String(base || fallbackBase()).replace(/\/+$/, ''), fn);
}

function currentBase() {
  return store.getStore() || fallbackBase();
}

module.exports = {
  PORT,
  firstHeader,
  isLocalHost,
  isPublicHost,
  beamupSuffix,
  withPublicSuffix,
  configuredBase,
  fallbackBase,
  baseUrl,
  withRequestBase,
  currentBase,
};
