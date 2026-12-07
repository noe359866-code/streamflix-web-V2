'use strict';

/**
 * Servidor HTTP del addon.
 *
 *   PORT=7000 node server.js
 *
 * Rutas:
 *   /manifest.json                     manifiesto para Stremio
 *   /stream/series/tt1234567:1:3.json  protocolo de addons
 *   /debug/tt1234567:1:3               diagnóstico: título IMDb, búsquedas,
 *                                      coincidencias y streams encontrados
 *   /health                            estado del servicio
 *   /                                  página de instalación
 */

const http = require('http');
const { getRouter } = require('stremio-addon-sdk');
const { builder, manifest } = require('./addon');
const { resolveStreams } = require('./lib/pipeline');
const { parseImdbId } = require('./lib/imdb');
const { blockedHosts } = require('./lib/blocklist');
const { ALL_SOURCES } = require('./lib/pipeline');
const relay = require('./lib/relay');
const proxy = require('./lib/proxy');

const PORT = Number(process.env.PORT || 7000);

// Revisión desplegada. Dokku/BeamUp exporta GIT_REV; Heroku usa
// HEROKU_SLUG_COMMIT y Render RENDER_GIT_COMMIT. Sirve para que el CI pueda
// comprobar que el contenedor nuevo está realmente en producción.
const BUILD_REV = String(
  process.env.GIT_REV
  || process.env.SOURCE_VERSION
  || process.env.HEROKU_SLUG_COMMIT
  || process.env.RENDER_GIT_COMMIT
  || ''
).trim();

const addonRouter = getRouter(builder.getInterface());

/**
 * Cabeceras anti-caché.
 *
 * BeamUp pone nginx (y Cloudflare) delante del contenedor. Si se cachea
 * `/manifest.json`, Stremio sigue viendo la versión vieja del addon y no
 * llega a pedir streams para los IDs `tt…`. `X-Accel-Expires: 0` es lo que
 * nginx respeta por defecto para no guardar la respuesta en `proxy_cache`.
 */
const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'X-Accel-Expires': '0',
};

function applyNoCache(res) {
  for (const name of Object.keys(NO_CACHE_HEADERS)) {
    res.setHeader(name, NO_CACHE_HEADERS[name]);
  }
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...NO_CACHE_HEADERS,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
  });
  res.end(data);
}

function baseUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    || (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}

function landingPage(req) {
  const base = baseUrl(req);
  const manifestUrl = `${base}/manifest.json`;
  const installUrl = manifestUrl.replace(/^https?:\/\//, 'stremio://');
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${manifest.name}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
         background: radial-gradient(circle at 20% 0%, #1d2440, #0a0c14 60%); color: #e8ecf5;
         min-height: 100vh; display: flex; justify-content: center; padding: 48px 20px; }
  main { max-width: 760px; width: 100%; }
  .card { background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.1);
          border-radius: 18px; padding: 30px; box-shadow: 0 18px 50px rgba(0,0,0,.35); }
  h1 { margin: 0 0 6px; font-size: 30px; letter-spacing: -.02em; }
  .tag { display: inline-block; font-size: 12px; font-weight: 700; letter-spacing: .08em;
         text-transform: uppercase; color: #9fd0ff; background: rgba(88,166,255,.14);
         border: 1px solid rgba(88,166,255,.35); border-radius: 999px; padding: 5px 11px; margin-bottom: 16px; }
  p { line-height: 1.6; color: #b9c3d6; }
  ol { line-height: 1.8; color: #c7d1e3; padding-left: 22px; }
  a.btn { display: inline-block; margin: 8px 8px 8px 0; padding: 12px 20px; border-radius: 10px;
          background: #3b82f6; color: #fff; text-decoration: none; font-weight: 700; }
  code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
  .url { display: block; margin-top: 10px; padding: 12px 14px; background: #0c1220;
         border: 1px solid rgba(255,255,255,.12); border-radius: 10px; color: #8fd0ff;
         word-break: break-all; text-decoration: none; }
  .muted { color: #7f8aa3; font-size: 13px; }
  ul { color: #b9c3d6; line-height: 1.7; }
</style>
</head>
<body>
<main>
  <div class="card">
    <div class="tag">Solo streams HLS · sin catálogo</div>
    <h1>${manifest.name}</h1>
    <p>Series asiáticas (K-dramas) con subtítulos en español desde
       <strong>DoramasYT</strong>, <strong>DoramasFlix</strong> (co / .in),
       <strong>Doramasia</strong>, <strong>TuDorama</strong> y
       <strong>DoramasFlix.beer</strong>.</p>
    <p>Este addon <strong>no añade catálogos</strong>: no verás listas ni fichas nuevas.
       Abre cualquier serie en Stremio y el addon buscará su título de IMDb en
       esas webs y devolverá los enlaces <code>.m3u8</code> disponibles.</p>

    <a class="btn" href="${installUrl}">Instalar en Stremio</a>
    <a class="btn" style="background:#1f6feb" href="${manifestUrl}">Ver manifest.json</a>

    <ol>
      <li>Copia la URL del manifiesto.</li>
      <li>En Stremio: <strong>Addons → Pegar URL del addon</strong>.</li>
      <li>Abre una serie y elige un stream de <strong>${manifest.name}</strong>.</li>
    </ol>

    <a class="url mono" href="${manifestUrl}">${manifestUrl}</a>

    <p style="margin-top:26px"><strong>Diagnóstico</strong></p>
    <p class="muted">Añade un ID de IMDb al final de <code>/debug/</code> para ver qué título se
       resolvió, qué se buscó en cada web y qué streams se encontraron.</p>
    <ul>
      <li><a class="mono" href="/debug/tt6751668?type=movie">/debug/tt6751668?type=movie</a> — película</li>
      <li><a class="mono" href="/debug/tt13433812:1:3">/debug/tt13433812:1:3</a> — serie, T1E3</li>
      <li><a class="mono" href="/debug/tt13433812:1:3?fresh=1">…?fresh=1</a> — sin caché</li>
    </ul>
    <p class="muted">Estado: <a class="mono" href="/health">/health</a></p>
  </div>
</main>
</body>
</html>`;
}

async function handleDebug(req, res, url) {
  let raw = url.pathname.replace(/^\/debug\/?/, '');
  try { raw = decodeURIComponent(raw); } catch (_) {}
  if (!raw) raw = url.searchParams.get('imdb') || '';
  const id = raw.trim();
  if (!parseImdbId(id)) {
    sendJson(res, 400, { error: 'ID inválido', hint: 'Usa /debug/tt1234567 o /debug/tt1234567:1:3' });
    return;
  }
  const typeParam = url.searchParams.get('type');
  let type = typeParam === 'movie' || typeParam === 'series' ? typeParam : '';
  if (!type) type = id.includes(':') ? 'series' : 'movie';
  const fresh = url.searchParams.get('fresh') === '1';
  const budget = Math.min(90000, Math.max(15000, Number(url.searchParams.get('budget')) || 45000));

  try {
    const result = await resolveStreams({ id, type, budgetMs: budget, fresh, deepDiag: true });
    sendJson(res, 200, {
      ok: result.ok,
      id: result.id,
      requested: { type, ...result.want },
      reason: result.reason || null,
      info: result.info || null,
      queries: result.queries || [],
      search: result.search || [],
      sources: result.sources || [],
      streams: (result.streams || []).map((s) => ({
        source: s.source,
        server: s.server,
        quality: s.quality,
        audio: s.audio,
        url: s.url,
        match: s.matchTitle,
        season: s.matchedSeason,
        episode: s.matchedEpisode,
        exact: s.matchExact,
      })),
      cached: !!result.cached,
      ms: result.ms,
    });
  } catch (e) {
    sendJson(res, 500, { error: e.message });
  }
}

/** Estado del relay sin filtrar la IP del agente a quien no tiene el token. */
function publicRelayStatus(url) {
  const st = relay.status();
  if (!relay.checkToken(url.searchParams.get('token') || '')) delete st.agentIp;
  return st;
}

function relayToken(req, url) {
  return url.searchParams.get('token')
    || req.headers['x-relay-token']
    || '';
}

async function handleRelayPoll(req, res, url) {
  applyNoCache(res); // un long-poll cacheado en el borde rompería al agente
  const token = relayToken(req, url);
  if (!relay.checkToken(token)) {
    sendJson(res, relay.enabled() ? 401 : 503, {
      error: relay.enabled() ? 'token inválido' : 'relay desactivado (falta RELAY_TOKEN en el hosting)',
    });
    return;
  }
  const wait = Number(url.searchParams.get('wait')) || 25000;
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const job = await relay.poll(wait, ip);
  sendJson(res, 200, { job: job || null });
}

function handleRelayResult(req, res) {
  applyNoCache(res);
  // El token va en la query o en la cabecera; el cuerpo es el resultado.
  let raw = '';
  let tooBig = false;
  req.on('data', (chunk) => {
    if (tooBig) return;
    raw += chunk;
    if (raw.length > 6_000_000) {
      tooBig = true;
      sendJson(res, 413, { error: 'resultado demasiado grande' });
    }
  });
  req.on('end', () => {
    if (tooBig) return;
    if (!relay.checkToken(relayToken(req, new URL(req.url, 'http://localhost')))) {
      sendJson(res, relay.enabled() ? 401 : 503, { error: 'token inválido' });
      return;
    }
    let body;
    try { body = JSON.parse(raw || '{}'); } catch (_) {
      sendJson(res, 400, { error: 'JSON inválido' });
      return;
    }
    const ok = relay.deliver(body.id, body);
    sendJson(res, ok ? 200 : 410, { ok, error: ok ? null : 'trabajo desconocido o caducado' });
  });
  req.on('error', () => {
    if (!res.headersSent) sendJson(res, 400, { error: 'petición interrumpida' });
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (_) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,OPTIONS',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/debug')) {
    handleDebug(req, res, url);
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/ping')) {
    sendJson(res, 200, {
      ok: true,
      name: manifest.name,
      version: manifest.version,
      resources: manifest.resources,
      catalogs: manifest.catalogs.length,
      sources: ALL_SOURCES.map((s) => s.key),
      blocked: blockedHosts(),
      relay: publicRelayStatus(url),
      proxy: proxy.status(),
      rev: BUILD_REV || null,
      node: process.version,
      uptime: Math.round(process.uptime()),
    });
    return;
  }

  // Relay doméstico: el agente del usuario pregunta por trabajo, lo ejecuta
  // desde su IP residencial y devuelve el resultado (ver lib/relay.js).
  if (url.pathname === '/relay/poll' && req.method === 'GET') {
    handleRelayPoll(req, res, url);
    return;
  }
  if (url.pathname === '/relay/result' && req.method === 'POST') {
    handleRelayResult(req, res);
    return;
  }
  if (url.pathname === '/relay/status' && req.method === 'GET') {
    applyNoCache(res);
    sendJson(res, 200, publicRelayStatus(url));
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(landingPage(req));
    return;
  }

  // Protocolo de addons (manifest, stream, etc.)
  //
  // El router del SDK reescribe `Cache-Control` (p. ej. `max-age=60, public`)
  // en las respuestas de recursos. Con nginx/Cloudflare delante, eso deja el
  // manifest viejo "pegado" y Stremio no actualiza el addon, así que aquí se
  // fuerza nuestra política: el router no puede sobrescribirla.
  applyNoCache(res);
  const rawSetHeader = res.setHeader.bind(res);
  res.setHeader = (name, value) => (
    String(name).toLowerCase() === 'cache-control' ? res : rawSetHeader(name, value)
  );
  addonRouter(req, res, () => {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ err: 'not found' }));
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════════╗');
  console.log('  ║   K-Drama HLS · Addon Stremio            ║');
  console.log('  ║   Solo streams HLS · IDs de IMDb (tt…)   ║');
  console.log('  ╚══════════════════════════════════════════╝');
  console.log('');
  console.log(`  Manifiesto: http://127.0.0.1:${PORT}/manifest.json`);
  console.log(`  Diagnóstico: http://127.0.0.1:${PORT}/debug/tt13433812:1:3`);
  console.log('  Pégalo en Stremio > Addons > Pegar URL del addon');
  console.log('');
});

module.exports = { server };
