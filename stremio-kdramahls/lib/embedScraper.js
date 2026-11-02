'use strict';

/**
 * Scraper de los proveedores de embeds «nuevos» (Vimeus, VideoAPI y UnlimPlay, más adaptadores históricos). Abre la página del player con cabeceras de iframe reales y
 * recorre hasta encontrar un `.m3u8`/MP4:
 *
 *   embed -> HTML/JS -> (packer / Base64 / %XX / invertido / concatenado)
 *         -> iframes + endpoints de configuración -> página del CDN -> HLS/MP4
 *
 * Basado en la investigación real de las webs y en el extractor HLS del repo
 * `noe359866-code/ZX`: cabeceras `Sec-Fetch-*`, `Referer`/`Origin` del iframe,
 * deep scan acotado, anti-SSRF y redacción de `view_key`/tokens.
 *
 * **FacilitoPlay NO se scrapea**: su documentación dice explícitamente que no
 * publica enlaces directos y prohíbe robots/precarga/ocultar el iframe. Se
 * mantiene como `kind: 'iframe'`.
 *
 * v3.10.0: está ACTIVO por defecto (se apaga con `HYDRA_SCRAPE_EMBEDS=0`).
 * `/extract`, `/extractor` y el CLI lo usan siempre que la URL pegada
 * pertenezca a uno de estos hosts. Sigue sin ejecutar JS del player.
 */

const { getPageFallback, DESKTOP_UA } = require('./http');
const dm = require('./directMedia');
const { isSafeUrl } = require('./safeUrl');
const vimeus = require('./vimeus');
const tukiplay = require('./tukiplay');
const videoapi = require('./videoapi');
const tonplayer = require('./tonplayer');
const unlimplay = require('./unlimplay');
const {
  hostOf, originOf, isMediaUrl, isHlsUrl, mediaExt, qualityFromUrl,
  prettyServer, redactSecrets, withTimeout, pMap, log,
} = require('./util');

const API_LIKE_RE = /\.(?:json|php|aspx?|do|txt|xml)(?:$|\?)|\/(?:api|ajax|v\d+|sources?|config|load|fetch|resolve|prorcp|rcp)(?:\/|$|\?)/i;

const PROVIDERS = [
  { key: 'ulp', label: unlimplay.SOURCE, mod: unlimplay, kind: 'unlimplay' },
  { key: 'vim', label: vimeus.SOURCE, mod: vimeus, kind: 'vimeus' },
  { key: 'tuk', label: tukiplay.SOURCE, mod: tukiplay, kind: 'tukiplay' },
  { key: 'vap', label: videoapi.SOURCE, mod: videoapi, kind: 'videoapi' },
  { key: 'ton', label: tonplayer.SOURCE, mod: tonplayer, kind: 'tonplayer' },
  {
    key: 'fpy', label: 'FacilitoPlay', kind: 'facilitoplay',
    noScrape: true,
    reason: 'FacilitoPlay no publica enlaces directos y su documentación prohíbe robots/precarga; se mantiene solo el iframe.',
    base: () => String(process.env.FACILITOPLAY_BASE || 'https://facilitoplay.com').replace(/\/+$/, ''),
  },
];

function originFor(p) {
  try { return p.base ? p.base() : p.mod.base(); } catch (_) { return ''; }
}

function hostMatches(host, baseHost) {
  const a = String(host || '').toLowerCase().replace(/^www\./, '');
  const b = String(baseHost || '').toLowerCase().replace(/^www\./, '');
  return !!a && !!b && (a === b || a.endsWith(`.${b}`));
}

/**
 * v3.10.0: ACTIVO por defecto. Se apaga solo con un `0/false/no/off`
 * explícito (`HYDRA_SCRAPE_EMBEDS=0`). Sigue siendo por título/ID, acotado y
 * con fallback al iframe; no es un crawler de catálogos.
 */
function scraperEnabled() {
  const raw = String(process.env.HYDRA_SCRAPE_EMBEDS ?? '').trim();
  if (!raw) return true;
  return !/^(0|false|no|off)$/i.test(raw);
}

/** Reconoce el proveedor por host (respeta los orígenes configurables). */
function detect(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); } catch (_) { return null; }
  for (const p of PROVIDERS) {
    const origin = originFor(p);
    if (origin && hostMatches(u.hostname, hostOf(origin))) {
      return {
        ...p,
        origin,
        referer: p.kind === 'vimeus'
          ? vimeus.referer()
          : `${origin}/`,
      };
    }
  }
  return null;
}

/** Normaliza alias/generadores públicos a la ruta real del player. */
function normalizeInput(rawUrl, provider) {
  const raw = String(rawUrl || '').trim();
  let u;
  try { u = new URL(raw); } catch (_) { return { url: raw, provider }; }
  const q = u.searchParams;

  if (provider.kind === 'vimeus' && /^\/e\/(?:movie|serie|anime)$/i.test(u.pathname)) {
    const built = vimeus.embedUrl({
      tmdbId: q.get('tmdb') || q.get('imdb') || '',
      movie: /\/e\/movie$/i.test(u.pathname),
      anime: /\/e\/anime$/i.test(u.pathname),
      season: q.get('se') || undefined,
      episode: q.get('ep') || undefined,
      viewKey: q.get('view_key') || undefined,
    });
    return { url: built || raw, provider };
  }

  if (provider.kind === 'videoapi' && /^\/api\/v1\/public\/embed$/i.test(u.pathname)) {
    const built = videoapi.embedUrl({
      tmdbId: q.get('tmdb'),
      type: q.get('type') || 'movie',
      season: q.get('season') || undefined,
      episode: q.get('episode') || undefined,
    });
    return { url: built || raw, provider };
  }

  if (provider.kind === 'tukiplay' && /^\/(?:movie|tv)\//i.test(u.pathname)) {
    return { url: `${provider.origin}${u.pathname.replace(/^\/(?:movie|tv)/, '/embed/$&')}`.replace('/embed//', '/embed/'), provider };
  }

  return { url: raw, provider };
}

/** Cabeceras de navegador para pedir el embed / un endpoint de configuración. */
function headersFor(provider, targetUrl, referer) {
  const api = API_LIKE_RE.test(targetUrl);
  const ref = referer || provider.referer;
  let origin = provider.origin;
  try {
    const refOrigin = originOf(ref);
    if (refOrigin && refOrigin !== provider.origin) origin = refOrigin;
  } catch (_) { /* noop */ }
  return {
    'User-Agent': DESKTOP_UA,
    Accept: api
      ? 'application/json, text/javascript, text/plain, */*;q=0.8'
      : 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
    Referer: ref,
    Origin: origin,
    ...(api
      ? {
        'X-Requested-With': 'XMLHttpRequest',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': originOf(targetUrl) === originOf(ref) ? 'same-origin' : 'cross-site',
      }
      : {
        'Sec-Fetch-Dest': 'iframe',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'cross-site',
        'Upgrade-Insecure-Requests': '1',
      }),
  };
}

/**
 * Cabeceras de REPRODUCCIÓN: si el HLS apareció en un CDN de terceros, ese
 * origen es el que valida el Referer (no el del agregador).
 */
function playbackHeaders(pageUrl, provider) {
  let origin = '';
  try { origin = originOf(pageUrl) || ''; } catch (_) { /* noop */ }
  const thirdParty = origin && origin !== provider.origin;
  return {
    Referer: thirdParty ? `${origin}/` : provider.referer,
    Origin: thirdParty ? origin : provider.origin,
    'User-Agent': DESKTOP_UA,
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
  };
}

function empty(provider, reason, extra = {}) {
  return {
    ok: false,
    provider: provider ? { key: provider.key, label: provider.label, base: provider.origin } : null,
    streams: [],
    diag: { reason, pages: 0, config: 0, hls: 0, mp4: 0, visited: [], errors: [], ...extra },
  };
}

/**
 * Extrae HLS/MP4 de una URL de embed.
 *
 * @param {string} rawUrl
 * @param {object} opts { fetchPage, deepBudget, timeoutMs, formats, audio, resolveEmbeds }
 * @returns {Promise<{ok, provider, streams, diag}>}
 */
async function scrape(rawUrl, opts = {}) {
  const provider = detect(rawUrl);
  if (!provider) return empty(null, 'host no soportado por el scraper de embeds');
  if (provider.noScrape) return empty(provider, provider.reason);
  if (!isSafeUrl(rawUrl)) return empty(provider, 'URL no permitida (anti-SSRF)');

  const { url: firstUrl } = normalizeInput(rawUrl, provider);
  const fetchPage = opts.fetchPage || ((u, o) => getPageFallback(u, o));
  const timeoutMs = Math.max(1, Number(opts.timeoutMs) || 12000);
  const deadline = Date.now() + timeoutMs;
  const budget = Math.max(1, Math.min(12, Number(opts.deepBudget) || 6));
  const formats = opts.formats || ['hls', 'video'];
  const diag = {
    reason: null, pages: 0, attempts: 0, config: 0, hls: 0, mp4: 0,
    visited: [], errors: [], budget,
  };
  const seen = new Set();
  const queue = [{ url: firstUrl, referer: provider.referer }];
  const streams = [];
  const pageOfStream = new Map();

  const call = (url, referer, extra = {}) => {
    if (!isSafeUrl(url)) return Promise.reject(new Error('URL no permitida (anti-SSRF)'));
    const headers = { ...headersFor(provider, url, referer), ...(extra.headers || {}) };
    const remaining = Math.min(Number(extra.timeoutMs) || timeoutMs, deadline - Date.now());
    if (remaining <= 0) return Promise.reject(new Error('presupuesto del scraper agotado'));
    return withTimeout(
      fetchPage(url, { ...extra, headers, referer: referer || provider.referer, timeoutMs: remaining, safeUrls: true }),
      remaining,
      'scrape'
    );
  };

  const visit = async (item) => {
    if (seen.has(item.url)) return null;
    if (diag.attempts >= budget || Date.now() >= deadline) return null;
    seen.add(item.url);
    diag.attempts++;
    diag.visited.push(redactSecrets(item.url));
    let page;
    try {
      page = await call(item.url, item.referer);
    } catch (e) {
      diag.errors.push(`${hostOf(item.url)}: ${redactSecrets(e.message)}`);
      return null;
    }
    diag.pages += 1;
    const pageUrl = page && page.url ? page.url : item.url;

    if (!isSafeUrl(pageUrl)) {
      diag.errors.push('Destino de redirección no permitido');
      return null;
    }
    // Las URLs firmadas sin extensión también son medios si HTTP confirmó
    // un MIME de vídeo/HLS; octet-stream por sí solo no demuestra que sea MP4.
    if (page && page.directMedia) {
      const mime = String(page.contentType || '').toLowerCase();
      const hls = isHlsUrl(pageUrl) || /mpegurl/.test(mime);
      const video = !!mediaExt(pageUrl) || /^video\//.test(mime);
      const format = hls ? 'hls' : 'video';
      return { pageUrl, config: [], media: (hls || video) && formats.includes(format)
        ? [dm.mediaResult({ url: pageUrl, format,
          quality: qualityFromUrl(pageUrl),
          ext: mediaExt(pageUrl) || (hls ? 'm3u8' : 'mp4'),
        }, { source: provider.label,
          headers: playbackHeaders(page.referer || item.referer || firstUrl, provider) })] : [] };
    }

    const list = await dm.extractFromHtml(String((page && page.body) || ''), {
      pageUrl,
      meta: {
        source: provider.label,
        audio: opts.audio || 'Latino / Castellano / Sub Español',
        referer: pageUrl,
        headers: playbackHeaders(pageUrl, provider),
      },
      // El deep scan lo controlamos aquí (con cabeceras por proveedor).
      resolveEmbeds: opts.resolveEmbeds === true,
      deep: false,
      fetchPage: (u, o) => call(u, pageUrl, o),
      formats,
      limit: 12,
    });

    const config = dm.findConfigUrls(String((page && page.body) || ''), pageUrl, { max: 5 })
      .filter((u) => isSafeUrl(u) && !seen.has(u) && u !== pageUrl);
    diag.config += config.length;
    return { pageUrl, media: list, config };
  };

  const complete = () => formats.every((format) => streams.some((s) => s.format === format));
  while (queue.length && diag.attempts < budget && Date.now() < deadline && !complete()) {
    const batch = queue.splice(0, Math.min(2, budget - diag.attempts));
    // eslint-disable-next-line no-await-in-loop
    const results = await pMap(batch, visit, 2);
    for (const r of results) {
      if (!r) continue;
      for (const s of r.media) {
        pageOfStream.set(s.url, r.pageUrl);
        streams.push(s);
      }
      if (!complete()) {
        for (const u of r.config) {
          if (queue.length >= 12) break;
          queue.push({ url: u, referer: r.pageUrl });
        }
      }
    }
  }

  const final = dm.dedupeMedia(streams.filter((s) => formats.includes(s.format)).map((s) => ({
    ...s,
    source: provider.label,
    server: s.server || provider.label,
    headers: { ...playbackHeaders(pageOfStream.get(s.url) || firstUrl, provider), ...(s.headers || {}) },
  })));
  diag.hls = final.filter((r) => r.format === 'hls').length;
  diag.mp4 = final.filter((r) => r.format === 'video').length;
  diag.truncated = queue.length > 0 && !complete();
  if (!final.length) diag.reason = Date.now() >= deadline
    ? 'presupuesto del scraper agotado sin HLS/MP4' : 'sin HLS/MP4 tras el deep scan del reproductor';
  if (opts.debug) log('embedScraper', provider.key, redactSecrets(firstUrl), `${final.length} streams`);

  return {
    ok: final.length > 0,
    provider: { key: provider.key, label: provider.label, base: provider.origin },
    streams: final,
    diag,
  };
}

module.exports = {
  PROVIDERS,
  detect,
  normalizeInput,
  headersFor,
  playbackHeaders,
  scraperEnabled,
  scrape,
};
