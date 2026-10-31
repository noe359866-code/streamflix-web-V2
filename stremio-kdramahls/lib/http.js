'use strict';

/**
 * Cliente HTTP con:
 * - jar de cookies mínimo (necesario para el POST caplist de DoramasYT / Laravel)
 * - redirecciones manuales (para NO descargar vídeos si un embed redirige a .mp4)
 * - cortocircuito si el destino es un .m3u8 directo
 * - límite de tamaño y timeouts
 */

const { absoluteUrl, hostOf, isHlsUrl, DESKTOP_UA } = require('./util');
const { isBlocked, blockHost, detectChallenge } = require('./blocklist');

/**
 * Proxy opcional para redes donde el hosting está bloqueado por Cloudflare.
 *
 *   PROXY_TEMPLATE=https://mi-proxy.example/?url={url}
 *
 * `{url}` se sustituye por la URL codificada (o tal cual con
 * PROXY_TEMPLATE_RAW=1). Sirve para proxies/scrapers que reciben la URL como
 * parámetro; sin variable no cambia nada.
 */
const PROXY_TEMPLATE = String(process.env.PROXY_TEMPLATE || '').trim();
const PROXY_RAW = process.env.PROXY_TEMPLATE_RAW === '1';

function viaProxy(u) {
  if (!PROXY_TEMPLATE) return u;
  const target = PROXY_RAW ? u : encodeURIComponent(u);
  return PROXY_TEMPLATE.includes('{url}')
    ? PROXY_TEMPLATE.replace('{url}', target)
    : PROXY_TEMPLATE + target;
}

/** ¿Está el host en la lista negra temporal? (se puede saltar con ignoreBlock) */
function blockedError(u) {
  const host = hostOf(u);
  if (host && isBlocked(host)) {
    const e = new Error(`Host bloqueado temporalmente: ${host}`);
    e.blocked = true;
    return e;
  }
  return null;
}

/** Registra bloqueos a partir de lo que devolvió el servidor. */
function noteBlock(status, body, headers, url) {
  const why = detectChallenge(status, body, headers);
  if (!why) return;
  const host = hostOf(url);
  if (!host) return;
  blockHost(host, { status, why });
}

const MAX_BODY = 3_000_000; // 3 MB
const REDIRECTS = [301, 302, 303, 307, 308];

// host -> Map(nombre -> valor)
const jar = new Map();

function storeCookies(pageUrl, headers) {
  try {
    const host = hostOf(pageUrl);
    if (!host || !headers || typeof headers.getSetCookie !== 'function') return;
    const sets = headers.getSetCookie() || [];
    if (!sets.length) return;
    if (!jar.has(host)) jar.set(host, new Map());
    const box = jar.get(host);
    for (const line of sets) {
      const pair = String(line).split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (name) box.set(name, value);
    }
    if (box.size > 40) {
      // evita crecimiento sin fin
      const keys = [...box.keys()];
      for (let i = 0; i < keys.length - 40; i++) box.delete(keys[i]);
    }
  } catch (_) {}
}

function cookieHeader(pageUrl) {
  try {
    const host = hostOf(pageUrl);
    const box = jar.get(host);
    if (!box || !box.size) return '';
    return [...box.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  } catch (_) {
    return '';
  }
}

function baseHeaders(referer, extra) {
  const h = {
    'User-Agent': DESKTOP_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
  };
  if (referer) h.Referer = referer;
  if (extra) for (const k of Object.keys(extra)) if (extra[k] != null) h[k] = String(extra[k]);
  return h;
}

/**
 * GET con redirecciones manuales.
 * Devuelve { url, body, status, referer, contentType, directMedia }.
 * Si el destino final es un .m3u8 (o binario de vídeo), NO descarga el cuerpo.
 */
async function getPage(url, opts = {}) {
  const {
    headers = {},
    timeoutMs = 12000,
    maxRedirects = 5,
    referer = '',
  } = opts;

  let current = String(url);
  let ref = referer;
  const seen = new Set();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!current) throw new Error('URL vacía');
    if (seen.has(current)) throw new Error('Bucle de redirección');
    seen.add(current);

    // Atajo: la URL ya es HLS -> no descargar nada
    if (isHlsUrl(current)) {
      return { url: current, body: '', status: 0, referer: ref, contentType: '', directMedia: true };
    }

    if (!opts.ignoreBlock) {
      const be = blockedError(current);
      if (be) throw be;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
    let res;
    try {
      const h = baseHeaders(ref || undefined, headers);
      const ck = cookieHeader(current);
      if (ck) h.Cookie = ck;
      res = await fetch(viaProxy(current), { headers: h, redirect: 'manual', signal: ctrl.signal });
    } catch (e) {
      clearTimeout(timer);
      throw new Error(`Red ${current}: ${e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || e}`);
    }
    clearTimeout(timer);

    const status = res.status || 0;
    let location = '';
    let ctype = '';
    try {
      location = res.headers.get('location') || '';
      ctype = String(res.headers.get('content-type') || '').toLowerCase();
    } catch (_) {}

    if (REDIRECTS.includes(status)) {
      const next = absoluteUrl(location, current);
      if (!next) throw new Error(`Redirección inválida en ${current}`);
      // Si redirige a HLS -> devolver sin descargar
      if (isHlsUrl(next)) {
        try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {}
        return { url: next, body: '', status, referer: current, contentType: ctype, directMedia: true };
      }
      ref = current;
      current = next;
      continue;
    }

    const finalUrl = res.url || current;
    storeCookies(finalUrl, res.headers);

    if (!res.ok) {
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {}
      noteBlock(status, '', res.headers, finalUrl);
      const e = new Error(`HTTP ${status} en ${finalUrl}`);
      e.status = status;
      e.url = finalUrl;
      throw e;
    }

    // Destino final de medios -> no leer el cuerpo
    if (isHlsUrl(finalUrl) && !/text\/html|application\/xhtml|application\/json/.test(ctype)) {
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {}
      return { url: finalUrl, body: '', status, referer: ref, contentType: ctype, directMedia: true };
    }
    if (/^(video|audio)\//.test(ctype) || /octet-stream/.test(ctype)) {
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {}
      return { url: finalUrl, body: '', status, referer: ref, contentType: ctype, directMedia: true };
    }

    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > MAX_BODY) {
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {}
      throw new Error(`Respuesta demasiado grande (${len}) en ${finalUrl}`);
    }

    const body = await res.text();
    if (body.length > MAX_BODY * 2) throw new Error(`HTML demasiado grande en ${finalUrl}`);
    noteBlock(200, body, res.headers, finalUrl);
    return { url: finalUrl, body, status, referer: ref, contentType: ctype, directMedia: false };
  }

  throw new Error('Demasiadas redirecciones');
}

/** POST x-www-form-urlencoded con cookies. Devuelve { status, url, json, text }. */
async function postForm(url, params, opts = {}) {
  const { referer = '', timeoutMs = 12000, headers = {} } = opts;
  const body = typeof params === 'string' ? params : new URLSearchParams(params || {}).toString();
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const h = baseHeaders(referer || undefined, {
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      ...headers,
    });
    try {
      const o = new URL(url).origin;
      if (!h.Origin) h.Origin = o;
    } catch (_) {}
    const ck = cookieHeader(url);
    if (ck) h.Cookie = ck;
    const be = blockedError(url);
    if (be) throw be;
    const res = await fetch(viaProxy(url), { method: 'POST', headers: h, body, redirect: 'follow', signal: ctrl.signal });
    storeCookies(res.url || url, res.headers);
    const text = await res.text();
    noteBlock(res.status || 0, text, res.headers, res.url || url);
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status || 0, url: res.url || url, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/** POST JSON. Devuelve { status, url, json, text }. */
async function postJson(url, data, opts = {}) {
  const { referer = '', timeoutMs = 12000, headers = {} } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const h = baseHeaders(referer || undefined, {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...headers,
    });
    const be = blockedError(url);
    if (be) throw be;
    const res = await fetch(viaProxy(url), {
      method: 'POST',
      headers: h,
      body: JSON.stringify(data || {}),
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const text = await res.text();
    noteBlock(res.status || 0, text, res.headers, res.url || url);
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status || 0, url: res.url || url, json, text };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { getPage, postForm, postJson, viaProxy, DESKTOP_UA };
