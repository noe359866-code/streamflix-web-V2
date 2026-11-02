'use strict';

/**
 * Servidor HTTP del addon.
 *
 *   PORT=7000 node server.js
 *
 * Rutas:
 *   /manifest.json                     manifiesto para Stremio
 *   /relay.m3u8?t=…                    relay firmado de HLS/segmentos/MP4
 *   /stream/series/tt1234567:1:3.json  protocolo de addons
 *   /debug/tt1234567:1:3               diagnóstico: título IMDb, búsquedas,
 *                                      coincidencias y streams encontrados
 *   /extract?url=…                     extractor HLS/MP4 de una URL concreta
 *   /extractor                         interfaz web del extractor
 *   /health                            estado del servicio
 *   /                                  página de instalación
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
// Instalar ANTES de cargar módulos que usan fetch(): así IMDb, resolvers,
// getPage y el scraper comparten el mismo proxy saliente.
const { installProxy, proxyStatus } = require('./lib/proxy');
installProxy();
const { getRouter } = require('stremio-addon-sdk');
const { builder, manifest } = require('./addon');
const { resolveStreams } = require('./lib/pipeline');
const { parseImdbId } = require('./lib/imdb');
const { blockedHosts } = require('./lib/blocklist');
const {
  ALL_SOURCES, SELECTABLE_SOURCES, effectiveSources, scraperEnabled, embedsEnabled,
} = require('./lib/pipeline');
const { normalizeId } = require('./lib/stremioIds');
const diagnostics = require('./lib/diagnostics');
const extractor = require('./lib/extractor');
const extractorPage = require('./lib/extractorPage');
const mediaRelay = require('./lib/mediaRelay');
const { redactSecrets } = require('./lib/util');

// /debug es un endpoint público: por defecto no expone nombres de fuentes.
// ?reveal=1 (o HYDRA_DEBUG_REVEAL=1) los muestra para depurar.
const REVEAL_SOURCES = /^(1|true|si|sí|on)$/i.test(String(process.env.HYDRA_DEBUG_REVEAL || ''));
const PROVIDER_TERMS = ALL_SOURCES
  .flatMap((s) => [s.key, s.label])
  .filter((x) => x && String(x).length > 2);
const HIDDEN_KEYS = new Set(['source', 'label', 'server', 'key', 'provider']);
const URL_KEYS = new Set(['url', 'ref', 'externalUrl', 'poster', 'href', 'logo']);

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
const LOGO_FILE = path.join(__dirname, 'logo.png');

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

const { baseUrl, withRequestBase } = require('./lib/publicBase');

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
    <div class="tag">Hydra · streams sin catálogo</div>
    <h1>${manifest.name}</h1>
    <p><strong>Hydra</strong> reúne en un solo addon todo lo que Stremio puede
       reproducir de una película o serie: HLS <code>.m3u8</code>, archivos
       directos (<code>.mp4</code>, <code>.mkv</code>, <code>.webm</code>…) y,
       si no hay nada mejor, el enlace a la ficha original. Nada de
       reproductores embebidos: solo enlaces que el reproductor de Stremio abre
       de verdad. Los cuatro players seleccionados y las webs de doramas están activos y sus nombres no se muestran:
       solo verás una lista limpia, ordenada por calidad.</p>
    <p>Este addon <strong>no añade catálogos</strong>: no verás listas ni fichas
       nuevas. Abre cualquier película o serie en Stremio y Hydra resolverá su
       título de IMDb y devolverá los enlaces disponibles.</p>

    <a class="btn" href="${installUrl}">Instalar en Stremio</a>
    <a class="btn" style="background:#1f6feb" href="${manifestUrl}">Ver manifest.json</a>
    <a class="btn" style="background:#238636" href="/diagnostico">Comprobar que funciona</a>
    <a class="btn" style="background:#6f42c1" href="/extractor">Extraer HLS/MP4 de una URL</a>

    <ol>
      <li>Copia la URL del manifiesto.</li>
      <li>En Stremio: <strong>Addons → Pegar URL del addon</strong>.</li>
      <li>Abre una película o serie y elige un stream de <strong>${manifest.name}</strong>.</li>
    </ol>

    <a class="url mono" href="${manifestUrl}">${manifestUrl}</a>

    <p style="margin-top:22px"><strong>¿No aparecen streams?</strong> Si instalaste
       el addon antes con otro nombre u otra URL, <strong>desinstálalo y vuelve
       a instalarlo</strong> con la de arriba: Stremio guarda la URL en el
       momento de instalar y el manifiesto antiguo puede quedar en caché.
       También puedes añadir <code>?v=${manifest.version}</code> al pegar la URL
       para saltar la caché del borde.</p>

    <p style="margin-top:26px"><strong>Diagnóstico</strong></p>
    <p class="muted">Añade un ID de IMDb al final de <code>/debug/</code> para ver qué título se
       resolvió, qué se buscó en cada web y qué streams se encontraron.</p>
    <ul>
      <li><a class="mono" href="/debug/tt6751668?type=movie">/debug/tt6751668?type=movie</a> — película</li>
      <li><a class="mono" href="/debug/tt13433812:1:3">/debug/tt13433812:1:3</a> — serie, T1E3</li>
      <li><a class="mono" href="/debug/tt13433812:1:3?fresh=1">…?fresh=1</a> — sin caché</li>
    </ul>
    <p class="muted">¿No cargan los enlaces en Stremio? Abre
       <a class="mono" href="/diagnostico">/diagnostico</a>: comprueba desde tu
       navegador si el host responde, si el manifiesto es el correcto y cuánto
       tarda en devolver enlaces (Stremio descarta las listas lentas).</p>
    <p class="muted">Estado: <a class="mono" href="/health">/health</a></p>
  </div>
</main>
</body>
</html>`;
}

/** Quita de /debug cualquier rastro del nombre de una fuente. */
function publicDebug(result, reveal) {
  if (reveal) return result;
  const scrubText = (text) => {
    let out = String(text);
    // Case-insensitive: un error de red puede traer el dominio en minúsculas
    // (`pelispedia.is`) aunque el nombre interno tenga mayúsculas.
    for (const term of PROVIDER_TERMS) {
      const raw = String(term);
      if (!raw) continue;
      const re = new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      out = out.replace(re, 'una fuente');
    }
    return out;
  };
  const clean = (value, key = '') => {
    if (Array.isArray(value)) return value.map((v) => clean(v, key));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (HIDDEN_KEYS.has(k)) continue;
        out[k] = clean(v, k);
      }
      return out;
    }
    if (typeof value === 'string' && !URL_KEYS.has(key)) return scrubText(value);
    return value;
  };
  return clean(result);
}

/**
 * `/extract` es público: por defecto devuelve SOLO los enlaces, sin nombres de
 * fuentes, sin `Referer` de las webs de origen y sin el diagnóstico interno.
 * `?reveal=1` (o HYDRA_DEBUG_REVEAL=1) muestra el resultado completo.
 */
function publicExtract(result, reveal) {
  if (reveal) return result;
  const clean = (s) => ({
    url: s.url,
    format: s.format,
    ext: s.ext,
    quality: s.quality,
    audio: s.audio,
  });
  const diag = result.diag || {};
  return publicDebug({
    ok: result.ok,
    error: result.error || null,
    requested: result.requested,
    hls: (result.hls || []).map(clean),
    mp4: (result.mp4 || []).map(clean),
    streams: (result.streams || []).map(clean),
    diag: {
      pages: diag.pages || 0,
      scannedPages: diag.scannedPages || 0,
      hls: diag.hls || 0,
      mp4: diag.mp4 || 0,
      ms: diag.ms || 0,
      reason: diag.reason || null,
    },
  }, false);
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
    const reveal = url.searchParams.get('reveal') === '1' || REVEAL_SOURCES;
    sendJson(res, 200, publicDebug({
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
    }, reveal));
  } catch (e) {
    sendJson(res, 500, { error: e.message });
  }
}

// Red de seguridad: Node 15+ MATA el proceso ante una promesa rechazada sin
// capturar. Cualquier `fetch` de fondo (una fuente que cae, un preview que
// tarda) tumbaba el contenedor y BeamUp pasaba a mostrar "Host Error" hasta
// el siguiente reinicio. Se registra y se sigue sirviendo.
process.on('unhandledRejection', (e) => {
  console.error('[hydra] promesa rechazada sin capturar:', (e && e.stack) || e);
});
process.on('uncaughtException', (e) => {
  console.error('[hydra] excepción no capturada:', (e && e.stack) || e);
});

const server = http.createServer(async (req, res) => {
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

  // Logo servido por el propio addon: el repositorio es privado, así que un
  // enlace a raw.githubusercontent.com daría 404 en el cliente de Stremio.
  if (req.method === 'GET' && url.pathname === '/logo.png') {
    try {
      const png = fs.readFileSync(LOGO_FILE);
      applyNoCache(res);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
      res.end(png);
    } catch (_) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('logo no disponible');
    }
    return;
  }

  // El manifiesto se sirve aquí (y no por el router del SDK) para calcular la
  // URL ABSOLUTA del logo con el dominio público real de cada despliegue.
  if (req.method === 'GET' && url.pathname === '/manifest.json') {
    sendJson(res, 200, { ...manifest, logo: `${baseUrl(req)}/logo.png` });
    return;
  }

  // Diagnóstico ligero: muestra a qué ID de IMDb se traduce un ID externo.
  // Útil para comprobar que Stremio llama al addon desde catálogos de anime
  // o TMDB (por ejemplo /resolve?id=kitsu:1:5&type=anime).
  if (req.method === 'GET' && url.pathname === '/resolve') {
    const rawId = url.searchParams.get('id') || '';
    const rawType = url.searchParams.get('type') || 'series';
    let out = null;
    try { out = await normalizeId(rawId, rawType); } catch (_) {}
    sendJson(res, 200, { ok: !!out, id: rawId, type: rawType, normalized: out });
    return;
  }

  // Extractor por URL: ficha/capítulo/contendedor de las 3 fuentes nuevas,
  // reproductor de terceros o un .m3u8/.mp4 ya directo. No pasa por IMDb.
  if (req.method === 'GET' && url.pathname === '/extract') {
    const target = url.searchParams.get('url') || '';
    if (!target) {
      sendJson(res, 400, { error: 'Falta url', hint: '/extract?url=https://…/capitulo/…' });
      return;
    }
    const reveal = url.searchParams.get('reveal') === '1' || REVEAL_SOURCES;
    const deepRaw = String(url.searchParams.get('deep') || '1');
    try {
      const result = await extractor.extractFromUrl(target, {
        season: url.searchParams.get('season'),
        episode: url.searchParams.get('episode'),
        movie: url.searchParams.get('movie'),
        format: url.searchParams.get('format') || 'all',
        deep: !/^(0|false|no|off)$/i.test(deepRaw),
        probe: url.searchParams.get('probe') === '1',
        audio: url.searchParams.get('audio') || '',
        deepBudget: Math.min(12, Math.max(1, Number(url.searchParams.get('deepBudget')) || 6)),
        timeoutMs: Math.min(20000, Math.max(2000, Number(url.searchParams.get('timeout')) || 12000)),
        budgetMs: Math.min(60000, Math.max(5000, Number(url.searchParams.get('budget')) || 35000)),
      });
      sendJson(res, 200, publicExtract(result, reveal));
    } catch (e) {
      sendJson(res, 500, { error: redactSecrets(e.message) });
    }
    return;
  }

  // UI mínima del extractor (sin nombres de fuentes, como la landing).
  if (req.method === 'GET' && (url.pathname === '/extractor' || url.pathname === '/extractor/')) {
    applyNoCache(res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(extractorPage.page({ version: manifest.version, base: baseUrl(req) }));
    return;
  }

  // Relay firmado de HLS/MP4: Stremio pide aquí el manifiesto y los segmentos,
  // y el addon los reenvía por el proxy saliente con las cabeceras del origen.
  if ((req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS')
    && url.pathname.startsWith('/relay')) {
    await mediaRelay.handleRelay(req, res, url, { base: baseUrl(req) });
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
      sources: ALL_SOURCES.length,
      // Registro histórico interno; availableSources indica players y doramas permitidos.
      availableSources: SELECTABLE_SOURCES.length,
      activeSources: effectiveSources().length,
      scrapeEmbeds: scraperEnabled(),
      // FacilitoPlay se entrega como external; HYDRA_EMBEDS=1 es depuración.
      embedsEnabled: embedsEnabled(),
      // Proxy saliente (si está configurado), SIEMPRE con credenciales ocultas.
      proxy: { ...proxyStatus(), noProxy: publicDebug({ value: proxyStatus().noProxy }, false).value },
      // Relay de streams: URLs firmadas de este mismo addon.
      relay: mediaRelay.relayStatus(),
      blocked: blockedHosts().length,
      publicBase: baseUrl(req),
      rev: BUILD_REV || null,
      node: process.version,
      uptime: Math.round(process.uptime()),
    });
    return;
  }

  // Página de comprobación pensada para el navegador del usuario: distingue
  // "el host está caído" (Host Error de BeamUp) de "el host responde pero no
  // hay enlaces". Todo se ejecuta en el cliente contra este mismo origen.
  if (req.method === 'GET' && (url.pathname === '/diagnostico' || url.pathname === '/diagnostico/')) {
    applyNoCache(res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(diagnostics.page({ version: manifest.version, base: baseUrl(req) }));
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    // El HTML también puede quedar cacheado en el borde: sin esto, un
    // despliegue nuevo seguiría sirviendo la landing vieja.
    applyNoCache(res);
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
  // La base pública de ESTA petición viaja en AsyncLocalStorage: toStream()
  // la usa para construir las URLs absolutas del relay que ve Stremio.
  withRequestBase(baseUrl(req), () => {
    addonRouter(req, res, () => {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ err: 'not found' }));
    });
  });
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log('');
    console.log('  ╔══════════════════════════════════════════╗');
    console.log('  ║   Hydra · Addon Stremio                  ║');
    console.log('  ║   Players y doramas activos · IMDb (tt…) ║');
    console.log('  ╚══════════════════════════════════════════╝');
    console.log('');
    console.log(`  Manifiesto: http://127.0.0.1:${PORT}/manifest.json`);
    console.log(`  Diagnóstico: http://127.0.0.1:${PORT}/debug/tt13433812:1:3`);
    console.log('  Pégalo en Stremio > Addons > Pegar URL del addon');
    console.log('');
  });
}

module.exports = { server, baseUrl, landingPage, publicDebug, publicExtract };
