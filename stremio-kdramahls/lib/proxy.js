'use strict';

/**
 * Proxy saliente para el addon desplegado en un datacenter (BeamUp/Render).
 *
 * Algunas webs bloquean las IP de hosting. Este módulo instala un dispatcher
 * global de undici para que TODOS los `fetch()` del proceso (getPage, IMDb,
 * resolvers, scraper…) salgan por un proxy residencial.
 *
 * v3.10.1 (petición explícita del usuario): `proxy.config.json` EN EL REPO
 * contiene usuario, contraseña, host y puertos reales, y es el valor por
 * defecto para que BeamUp lo use sin configurar secrets. AVISO: al hacer
 * commit/push esos valores quedan visibles para quien vea la rama. Se pueden
 * sobrescribir con `HYDRA_PROXY_URL` o desactivar con `HYDRA_PROXY_DISABLE=1`
 * / `HYDRA_PROXY_NO_CONFIG=1`. Los logs y `/health` SIEMPRE redactan las
 * credenciales (`***:***`).
 *
 *   HYDRA_PROXY_URL=http://USUARIO:PASSWORD@host:6969   (prioridad máxima)
 *   HYDRA_PROXY_URL=socks5://USUARIO:PASSWORD@host:9696
 *   HYDRA_PROXY_SCHEME=socks5                          (elige el puerto SOCKS del repo)
 *
 * variables:
 *   HYDRA_PROXY_URL         URI completa del proxy (http/https/socks4/socks5)
 *   HYDRA_PROXY_SCHEME      http | socks5 para `proxy.config.json`
 *   HYDRA_PROXY_DISABLE=1   desactiva el proxy aunque exista la variable
 *   HYDRA_PROXY_NO_CONFIG=1 ignora `proxy.config.json` (tests / despliegues limpios)
 *   HYDRA_PROXY_USE_ENV=1   acepta también HTTPS_PROXY/HTTP_PROXY/ALL_PROXY
 *   HYDRA_PROXY_NO_PROXY    añade exenciones a NO_PROXY
 *   HYDRA_PROXY_TIMEOUT     ms para conectar con el proxy SOCKS (10000)
 *   NO_PROXY                lista estándar; localhost/127.0.0.1 siempre exento
 *
 * Se usa `setGlobalDispatcher`, así que no hace falta parchear `global.fetch`:
 * Node 18+ comparte el dispatcher global con undici. `PROXY_TEMPLATE` (el
 * proxy de plantilla antiguo de `lib/http.js`) se ignora mientras esto esté
 * activo para no aplicar dos proxies a la misma petición.
 */

const tls = require('node:tls');
const fs = require('node:fs');
const path = require('node:path');
const {
  Agent, ProxyAgent, getGlobalDispatcher, setGlobalDispatcher,
} = require('undici');
const { SocksClient } = require('socks');
const DispatcherBase = require('undici/lib/dispatcher/dispatcher-base');
const { kDispatch, kClose, kDestroy } = require('undici/lib/core/symbols');
const { log, redactSecrets } = require('./util');

const ORIGINAL_DISPATCHER = getGlobalDispatcher();
const CONFIG_PATH = path.join(__dirname, '..', 'proxy.config.json');
let installed = null;

const TRUE_RE = /^(1|true|si|sí|yes|on)$/i;
const FALSE_RE = /^(0|false|no|off)$/i;

function env(name) {
  const v = process.env[name];
  return v == null ? '' : String(v).trim();
}

/** Configuración por defecto que vive en el repo (petición explícita). */
function repoConfig() {
  if (TRUE_RE.test(env('HYDRA_PROXY_NO_CONFIG'))) return null;
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (!cfg || !cfg.host || !cfg.username || !cfg.password) return null;
    return cfg;
  } catch (_) {
    return null;
  }
}

function repoUri() {
  const cfg = repoConfig();
  if (!cfg) return '';
  const raw = String(env('HYDRA_PROXY_SCHEME') || cfg.defaultScheme || 'http').toLowerCase();
  const socks = /^socks(?:5|5h|4|4a)?$/.test(raw);
  const scheme = socks ? (/^socks4/.test(raw) ? 'socks4' : 'socks5') : 'http';
  const port = Number(env('HYDRA_PROXY_PORT'))
    || (socks ? Number(cfg.socksPort) || 9696 : Number(cfg.httpPort) || 6969);
  const user = encodeURIComponent(cfg.username);
  const pass = encodeURIComponent(cfg.password);
  return `${scheme}://${user}:${pass}@${cfg.host}:${port}`;
}

/** Orden: HYDRA_PROXY_URL > variables estándar (si se permite) > repo. */
function readProxyConfig() {
  if (TRUE_RE.test(env('HYDRA_PROXY_DISABLE'))) return { uri: '', source: null };
  const explicit = env('HYDRA_PROXY_URL');
  if (explicit) return { uri: explicit, source: 'env' };
  if (TRUE_RE.test(env('HYDRA_PROXY_USE_ENV'))) {
    const fromEnv = env('HTTPS_PROXY') || env('https_proxy') || env('HTTP_PROXY')
      || env('http_proxy') || env('ALL_PROXY') || env('all_proxy');
    if (fromEnv) return { uri: fromEnv, source: 'env' };
  }
  const fromRepo = repoUri();
  if (fromRepo) return { uri: fromRepo, source: 'repo' };
  return { uri: '', source: null };
}

function redactUri(uri) {
  try {
    const u = new URL(uri);
    if (u.username) u.username = '***';
    if (u.password) u.password = '***';
    return u.toString();
  } catch (_) {
    return redactSecrets(uri);
  }
}

// Las sondas reales de Actions encontraron menos timeouts con conexión directa
// a los players. Los doramas y los CDN de terceros conservan su política proxy.
function directPlayerHosts() {
  if (FALSE_RE.test(env('HYDRA_PLAYERS_DIRECT'))) return [];
  return [require('./vimeus'), require('./videoapi'), require('./unlimplay'), require('./facilitoplay')]
    .map((provider) => { try { return new URL(provider.base()).hostname; } catch (_) { return ''; } })
    .filter(Boolean);
}
function noProxyValue() {
  const parts = [
    'localhost', '127.0.0.1', '::1', '.localhost', ...directPlayerHosts(),
    env('NO_PROXY'), env('no_proxy'), env('HYDRA_PROXY_NO_PROXY'),
  ].filter(Boolean).flatMap((x) => String(x).split(/[,\s]/))
    .map((x) => x.trim()).filter(Boolean);
  return [...new Set(parts)].join(',');
}

/** Matcher de NO_PROXY con puertos, comodines y subdominios. */
function buildNoProxyMatcher(value) {
  const raw = String(value || '').trim();
  if (raw === '*' || raw.split(/[,\s]/).includes('*')) return () => false;
  const entries = raw.split(/[,\s]/).map((x) => x.trim().toLowerCase()).filter(Boolean)
    .map((entry) => {
      const m = entry.match(/^(.+):(\d+)$/);
      return m
        ? { host: m[1], port: Number(m[2]) }
        : { host: entry, port: 0 };
    });
  return (url) => {
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1'
      || host.endsWith('.localhost')) return false;
    for (const e of entries) {
      if (e.port && e.port !== port) continue;
      const h = e.host.replace(/^\*?\./, '').replace(/^\*/, '');
      if (!h) continue;
      if (host === h || host.endsWith(`.${h}`) || (e.host.startsWith('*') && host.endsWith(h))) return false;
      if (e.host.startsWith('.') && host.endsWith(e.host)) return false;
    }
    return true;
  };
}

function originOf(opts) {
  if (opts && opts.origin) return String(opts.origin);
  if (opts && (opts.host || opts.hostname)) {
    const proto = opts.protocol || 'http:';
    return `${proto.endsWith(':') ? proto : `${proto}:`}//${opts.host || opts.hostname}${opts.port ? `:${opts.port}` : ''}`;
  }
  return '';
}

/**
 * Router: elige proxy/directo por URL. Extiende DispatcherBase para conservar
 * close()/destroy()/interceptors de undici sin reimplementarlos.
 */
class ProxyRouter extends DispatcherBase {
  constructor({ direct, http, https, shouldProxy }) {
    super();
    this.direct = direct;
    this.http = http || direct;
    this.https = https || this.http;
    this.shouldProxy = shouldProxy;
    this.children = [...new Set([direct, this.http, this.https])];
  }

  [kDispatch](opts, handler) {
    let url = null;
    try { url = new URL(originOf(opts)); } catch (_) { /* se intenta con proxy */ }
    const bypass = url ? !this.shouldProxy(url) : false;
    const secure = url ? url.protocol === 'https:' : /https/.test(String(opts.protocol || ''));
    const target = bypass ? this.direct : (secure ? this.https : this.http);
    return target.dispatch(opts, handler);
  }

  async [kClose]() {
    await Promise.all(this.children.map((d) => d.close().catch(() => {})));
  }

  async [kDestroy](err) {
    await Promise.all(this.children.map((d) => d.destroy(err).catch(() => {})));
  }
}

function socksConnector(uri) {
  const u = new URL(uri);
  const proxy = {
    host: u.hostname,
    port: Number(u.port) || 1080,
    type: /^socks4/.test(u.protocol) ? 4 : 5,
  };
  if (u.username) proxy.userId = decodeURIComponent(u.username);
  if (u.password) proxy.password = decodeURIComponent(u.password);
  const timeout = Number(env('HYDRA_PROXY_TIMEOUT')) || 10000;

  return (opts, callback) => {
    const host = opts.hostname || opts.host;
    const port = Number(opts.port) || (opts.protocol === 'https:' ? 443 : 80);
    const secure = opts.protocol === 'https:' || /^https:/.test(String(opts.origin || ''));
    if (!host) return callback(new Error('proxy SOCKS sin host de destino'));

    SocksClient.createConnection({
      proxy,
      destination: { host, port },
      command: 'connect',
      timeout,
    }, (err, info) => {
      if (err) return callback(err);
      const raw = info && info.socket;
      if (!raw) return callback(new Error('proxy SOCKS no devolvió socket'));
      if (!secure) return callback(null, raw);

      let done = false;
      const finish = (e, socket) => {
        if (done) return;
        done = true;
        callback(e, socket);
      };
      const secured = tls.connect({
        socket: raw,
        servername: opts.servername || host,
        ALPNProtocols: ['http/1.1'],
      });
      secured.once('secureConnect', () => finish(null, secured));
      secured.once('error', (e) => finish(e));
    });
  };
}

function buildDispatcher(uri, shouldProxy) {
  const u = new URL(uri);
  const direct = new Agent();
  if (/^https?:$/.test(u.protocol)) {
    // HTTP: petición absolute-form; HTTPS: túnel CONNECT. Ambos con Basic auth
    // sacada de la propia URI por ProxyAgent.
    const http = new ProxyAgent({ uri, proxyTunnel: false });
    const https = new ProxyAgent({ uri, proxyTunnel: true });
    return { dispatcher: new ProxyRouter({ direct, http, https, shouldProxy }), kind: 'http' };
  }
  if (/^socks(?:4|4a|5|5h)?:$/.test(u.protocol)) {
    const socks = new Agent({ connect: socksConnector(uri) });
    return { dispatcher: new ProxyRouter({ direct, http: socks, https: socks, shouldProxy }), kind: 'socks' };
  }
  throw new Error(`esquema de proxy no soportado: ${u.protocol}`);
}

/** Instala el dispatcher global. Idempotente y seguro si no hay proxy. */
function installProxy() {
  if (installed) return installed;
  const { uri, source } = readProxyConfig();
  const noProxy = noProxyValue();
  if (!uri) {
    installed = {
      enabled: false, kind: null, target: null, noProxy, source: null,
      reason: 'sin HYDRA_PROXY_URL ni proxy.config.json',
    };
    return installed;
  }
  try {
    const { dispatcher, kind } = buildDispatcher(uri, buildNoProxyMatcher(noProxy));
    setGlobalDispatcher(dispatcher);
    installed = {
      enabled: true,
      kind,
      target: redactUri(uri),
      noProxy,
      source,
      dispatcher,
      reason: null,
    };
    log('proxy', `${kind} (${source}) → ${installed.target}`, `NO_PROXY=${noProxy}`);
  } catch (e) {
    installed = {
      enabled: false,
      kind: null,
      target: redactUri(uri),
      noProxy,
      source,
      reason: redactSecrets(e.message),
    };
    log('proxy', 'no instalado:', installed.reason);
  }
  return installed;
}

function proxyStatus() {
  const s = installProxy();
  return {
    enabled: s.enabled,
    kind: s.kind,
    target: s.target,
    noProxy: s.noProxy,
    source: s.source,
    reason: s.reason,
  };
}

function proxyInstalled() {
  return !!installProxy().enabled;
}

/** Solo para tests: restaura el dispatcher original y permite reconfigurar. */
function resetProxy() {
  const current = installed;
  if (current && current.dispatcher) {
    Promise.resolve(current.dispatcher.close()).catch(() => {});
  }
  setGlobalDispatcher(ORIGINAL_DISPATCHER);
  installed = null;
}

module.exports = {
  installProxy,
  proxyStatus,
  proxyInstalled,
  resetProxy,
  redactUri,
  buildNoProxyMatcher,
  directPlayerHosts,
};
