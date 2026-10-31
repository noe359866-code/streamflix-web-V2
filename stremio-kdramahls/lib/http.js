'use strict';

/**
 * Cliente HTTP con:
 * - jar de cookies mínimo (necesario para el POST caplist de DoramasYT / Laravel)
 * - redirecciones manuales (para NO descargar vídeos si un embed redirige a .mp4)
 * - cortocircuito si el destino es un .m3u8 directo
 * - límite de tamaño y timeouts
 */

const { absoluteUrl, hostOf, isHlsUrl, DESKTOP_UA, log } = require('./util');
const { isBlocked, blockHost, detectChallenge } = require('./blocklist');
const relay = require('./relay');
const proxy = require('./proxy');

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

let lastFallbackLog = 0;
const PROXY_FALLBACK = process.env.PROXY_FALLBACK !== '0';

function noteFallback(tag, message) {
  if (Date.now() - lastFallbackLog < 60000) return;
  lastFallbackLog = Date.now();
  log(tag, `${message}: sigo con la IP del hosting`);
}

/**
 * Punto único de salida HTTP, con este orden:
 *
 *   1. **relay doméstico** (`RELAY_TOKEN`): lo ejecuta el agente del usuario
 *      desde su IP residencial, gratis.
 *   2. **proxies** (`PROXY_LIST` / `PROXY_API_URL`): `host:puerto` con
 *      credenciales, con rotación y reintento entre ellos.
 *   3. **IP del hosting**: `fetch` normal (o `PROXY_TEMPLATE` si está puesto).
 *
 * Cada salto tiene su propio respaldo: si el agente está apagado o todos los
 * proxies fallan, se cae al siguiente y, al final, a la IP del hosting. Así el
 * addon nunca se queda sin resolver por un proveedor caído.
 */
async function outbound(url, init = {}) {
  const signal = init.signal || null;

  if (relay.enabled()) {
    try {
      return await relay.request({
        url,
        method: init.method || 'GET',
        headers: init.headers || {},
        body: typeof init.body === 'string' ? init.body : '',
        redirect: init.redirect === 'follow' ? 'follow' : 'manual',
      }, { signal });
    } catch (e) {
      const kind = e && e.relayKind;
      const cantFallback = !relay.fallback() || kind === 'abort' || kind === 'timeout';
      if (cantFallback) throw e;
      relay.noteFallback(e && e.message);
      noteFallback('relay', `sin agente (${(e && e.message) || '?'})`);
    }
  }

  if (proxy.configured()) {
    try {
      return await proxy.request(url, init);
    } catch (e) {
      if (!PROXY_FALLBACK || (signal && signal.aborted)) throw e;
      noteFallback('proxy', `sin proxies (${(e && e.message) || '?'})`);
    }
  }

  return fetch(viaProxy(url), init);
}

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

/**
 * Lectores/proxies de respaldo. Algunas webs (DoramaExpress) devuelven 503 a
 * la IP de un hosting (BeamUp/Render son datacenter), mientras que sí atienden
 * a un proxy. Se usan SOLO si la petición directa falla con 403/429/5xx.
 *
 *   READERS=https://mi-lector/?url={urlenc}   (lista separada por comas)
 *
 * `{url}` = URL tal cual; `{urlenc}` = URL codificada.
 */
const READER_FALLBACK = process.env.WP_READER_FALLBACK !== '0';
const READERS = String(process.env.READERS || '').trim()
  ? String(process.env.READERS).split(',').map((x) => x.trim()).filter(Boolean)
  : [
    // Jina renderiza por su cuenta y devuelve el HTML tal cual; es el que mejor
    // aguanta desde un hosting. Los otros dos son proxies CORS clásicos y a
    // veces están caídos, por eso van después y con enfriamiento.
    'https://r.jina.ai/{url}',
    'https://api.allorigins.win/raw?url={urlenc}',
    'https://api.codetabs.com/v1/proxy?quest={urlenc}',
  ];
const READER_TTL = 10 * 60 * 1000;
const READER_COOLDOWN = 5 * 60 * 1000;
const readerOk = new Map(); // host -> ms de caducidad
const readerDown = new Map(); // plantilla -> ms de caducidad

function readerUrl(tpl, u) {
  const out = String(tpl)
    .replace('{urlenc}', encodeURIComponent(u))
    .replace('{url}', u);
  return out;
}

const RETRIABLE = [403, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524];

/** Descarga HTML a través de los readers, en orden, hasta que uno responda. */
async function getPageViaReader(url, opts = {}) {
  const { timeoutMs = 8000 } = opts;
  const deadline = Date.now() + 20000; // tope global: no comerse el presupuesto
  let last = null;
  for (const tpl of READERS) {
    if ((readerDown.get(tpl) || 0) > Date.now()) continue;
    const left = Math.min(timeoutMs, deadline - Date.now());
    if (left <= 0) break;
    const target = readerUrl(tpl, url);
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, left);
    try {
      const headers = {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
      };
      if (/r\.jina\.ai/.test(tpl)) headers['x-return-format'] = 'html';
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(target, { headers, signal: ctrl.signal });
      if (!res.ok) throw new Error(`reader HTTP ${res.status}`);
      // eslint-disable-next-line no-await-in-loop
      const body = await res.text();
      if (!body || body.length < 500) throw new Error('reader sin contenido');
      readerDown.delete(tpl);
      return { url, body, status: 200, referer: '', contentType: 'text/html', directMedia: false, via: hostOf(target) };
    } catch (e) {
      last = e;
      readerDown.set(tpl, Date.now() + READER_COOLDOWN);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`readers sin respuesta (${(last && last.message) || '?'})`);
}

/**
 * getPage con respaldo: primero directo y, si el host rechaza la IP del
 * hosting, por reader. El host que ya funcionó por reader se recuerda 10 min
 * para no pagar el 503 en cada petición.
 */
async function getPageFallback(url, opts = {}) {
  const host = hostOf(url);
  if (READER_FALLBACK && host && (readerOk.get(host) || 0) > Date.now()) {
    try {
      return await getPageViaReader(url, opts);
    } catch (_) {
      readerOk.delete(host);
    }
  }
  try {
    return await getPage(url, opts);
  } catch (e) {
    if (!READER_FALLBACK || !host) throw e;
    // Un 403 deja el host en la lista negra 20 min; el reader lo salta igual,
    // así que también se intenta cuando el error es "host bloqueado".
    const retriable = e.blocked || !e.status || RETRIABLE.includes(e.status);
    if (!retriable) throw e;
    let page;
    try {
      page = await getPageViaReader(url, opts);
    } catch (re) {
      const err = new Error(`${e.message} · ${re.message}${e.snippet ? ` · ${e.snippet.slice(0, 140)}` : ''}`);
      err.status = e.status;
      err.url = e.url;
      throw err;
    }
    readerOk.set(host, Date.now() + READER_TTL);
    log(`[http] ${host}: vía reader (${page.via}) tras ${e.message}`);
    return page;
  }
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
      res = await outbound(current, { headers: h, redirect: 'manual', signal: ctrl.signal });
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
      // Se guarda un trozo del cuerpo: es lo único que dice si el 403/503 viene
      // de Cloudflare ("Just a moment…"), de un WAF del hosting o del propio WP.
      let snippet = '';
      try { snippet = String(await res.text()).replace(/\s+/g, ' ').trim().slice(0, 400); } catch (_) {}
      noteBlock(status, snippet, res.headers, finalUrl);
      const e = new Error(`HTTP ${status} en ${finalUrl}`);
      e.status = status;
      e.url = finalUrl;
      if (snippet) e.snippet = snippet;
      let server = '';
      try { server = res.headers.get('server') || ''; } catch (_) {}
      if (server) e.server = server;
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
    const res = await outbound(url, { method: 'POST', headers: h, body, redirect: 'follow', signal: ctrl.signal });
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
    const res = await outbound(url, {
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

module.exports = {
  outbound,
  getPage,
  getPageFallback,
  getPageViaReader,
  readerUrl,
  postForm,
  postJson,
  viaProxy,
  DESKTOP_UA,
};
