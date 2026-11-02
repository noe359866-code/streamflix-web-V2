'use strict';

/**
 * Fachada URL -> HLS/MP4 para las tres fuentes nuevas y los reproductores
 * embebidos revisados en v3.9.0.
 *
 *   Mundo Donghua (`mdh`)  /donghua/<slug>  · /ver/<slug>/<n>
 *   PelisPedia   (`ppd`)  /pelicula/<slug> · /serie/<slug> · /capitulo/…
 *   AnimeD23     (`ad23`) /anime/<slug> · /capitulo/<slug>-ep-<n> ·
 *                         animed23.online/container.php?id=D23-…
 *   Vimeus / TukiPlay / VideoAPI / TONPlayer -> `lib/embedScraper.js`
 *   FacilitoPlay -> solo iframe (su documentación prohíbe enlaces directos)
 *
 * A diferencia del pipeline (que entra por ID de IMDb y busca por título),
 * aquí se pega directamente la URL de una ficha, capítulo, contenedor o
 * reproductor y se devuelven los enlaces `.m3u8` y los archivos directos.
 * Todo el trabajo sucio de HTML/JS lo hace `lib/directMedia.js`; el scraper
 * de embeds añade cabeceras de iframe y un deep scan acotado.
 *
 * Uso:
 *   const { extractFromUrl } = require('./lib/extractor');
 *   const r = await extractFromUrl('https://…/capitulo/…', { season: 1, episode: 2 });
 *   r.hls   -> [{ url, quality, … }]
 *   r.mp4   -> [{ url, quality, … }]   (MP4/M4V/MKV/WebM/MOV)
 *   r.streams -> la lista ya filtrada por `format`
 *
 * Seguridad: solo acepta URLs HTTP(S) públicas (nada de localhost, IPs
 * privadas ni metadatos de cloud). Los nombres de proveedores son internos;
 * `server.js` los oculta en `/extract` salvo `?reveal=1`.
 */

const { getPageFallback } = require('./http');
const dm = require('./directMedia');
const embedScraper = require('./embedScraper');
const { isPrivateHost, isSafeUrl } = require('./safeUrl');
const mundodonghua = require('./mundodonghua');
const pelispedia = require('./pelispedia');
const animed23 = require('./animed23');
const {
  hostOf, originOf, isHlsUrl, isMediaUrl, isHttpUrl, mediaExt, qualityFromUrl,
  prettyServer, redactSecrets, withTimeout, log,
} = require('./util');

const PROVIDERS = {
  mdh: {
    key: 'mdh', label: mundodonghua.SOURCE, mod: mundodonghua,
    audio: 'Sub Español',
  },
  ppd: {
    key: 'ppd', label: pelispedia.SOURCE, mod: pelispedia,
    audio: 'Latino',
  },
  ad23: {
    key: 'ad23', label: animed23.SOURCE, mod: animed23,
    audio: 'Sub Español',
  },
};

const NEW_PROVIDER_KEYS = ['mdh', 'ppd', 'ad23'];

function bool(v) {
  return /^(1|true|si|sí|yes|on)$/i.test(String(v == null ? '' : v).trim());
}

function int(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function hostMatches(host, baseHost) {
  const a = String(host || '').toLowerCase().replace(/^www\./, '');
  const b = String(baseHost || '').toLowerCase().replace(/^www\./, '');
  return !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
}

function baseOf(def) {
  try { return def.mod.base(); } catch (_) { return ''; }
}

/** URL de ficha sin querystring: los parámetros son del extractor, no del sitio. */
function cleanUrl(u) {
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/`;
}

/** Parámetros comunes: querystring de la URL u opciones explícitas del CLI/API. */
function wanted(u, opts = {}) {
  const q = u ? u.searchParams : new URLSearchParams();
  const movie = bool(opts.movie != null ? opts.movie : q.get('movie'));
  return {
    movie,
    season: int(opts.season != null ? opts.season : q.get('season'), 1, 1, 99),
    episode: int(opts.episode != null ? opts.episode : q.get('episode'), 1, 1, 9999),
  };
}

/**
 * Reconoce la URL y la traduce a (proveedor, ref, want) para `getStreams`.
 * También acepta el contenedor del reproductor de AnimeD23 y páginas sueltas
 * de reproductores de terceros (`key: 'embed'`).
 */
function detectProvider(input, opts = {}) {
  const raw = String(input || '').trim();
  let u;
  try { u = new URL(raw); } catch (_) { return { key: 'unknown', ref: raw }; }
  const host = u.hostname.toLowerCase();
  const path = u.pathname.replace(/\/+$/, '') || '/';
  const want = wanted(u, opts);
  let m;

  if (hostMatches(host, hostOf(baseOf(PROVIDERS.mdh)))) {
    // /ver/<slug>/<n> es un capítulo concreto.
    m = /^\/ver\/([a-z0-9-]+)\/(\d{1,4})(?:\.\d+)?$/i.exec(path);
    if (m) {
      return {
        key: 'mdh', ref: m[1], want: { ...want, movie: false, season: 1, episode: int(m[2], 1, 1, 9999) },
        pageType: 'episode', url: raw,
      };
    }
    m = /^\/donghua\/([a-z0-9-]+)$/i.exec(path);
    if (m) return { key: 'mdh', ref: m[1], want, pageType: 'show', url: raw };
    if (/^\/busquedas$/i.test(path) || path === '/') {
      return { key: 'mdh', search: u.searchParams.get('donghua') || u.searchParams.get('s') || '', want, url: raw };
    }
    return { key: 'mdh', ref: raw, want, pageType: 'page', url: raw };
  }

  if (hostMatches(host, hostOf(baseOf(PROVIDERS.ppd)))) {
    if (/^\/pelicula\/[a-z0-9-]+$/i.test(path)) {
      return { key: 'ppd', ref: cleanUrl(u), want: { ...want, movie: true }, pageType: 'movie', url: raw };
    }
    if (/^\/serie\/[a-z0-9-]+$/i.test(path)) {
      return { key: 'ppd', ref: cleanUrl(u), want: { ...want, movie: false }, pageType: 'show', url: raw };
    }
    m = /^\/capitulo\/([a-z0-9-]+)-temporada-(\d{1,2})-capitulo-(\d{1,4})$/i.exec(path);
    if (m) {
      return {
        key: 'ppd', ref: `${baseOf(PROVIDERS.ppd)}/serie/${m[1]}/`,
        want: { movie: false, season: int(m[2], 1, 1, 99), episode: int(m[3], 1, 1, 9999) },
        pageType: 'episode', url: raw,
      };
    }
    if (u.searchParams.get('s')) {
      return { key: 'ppd', search: u.searchParams.get('s'), want, url: raw };
    }
    return { key: 'ppd', ref: raw, want, pageType: 'page', url: raw };
  }

  if (hostMatches(host, hostOf(animed23.playerBase())) && /^\/container\.php$/i.test(path)) {
    const id = u.searchParams.get('id') || '';
    const lang = (u.searchParams.get('lang') || '').toUpperCase();
    return {
      key: 'ad23', container: { id, lang: /^(SUB|LAT|CAST)$/.test(lang) ? lang : '' },
      want: { ...want, audio: animed23.audioForLang(lang) },
      pageType: 'container', url: raw,
    };
  }

  if (hostMatches(host, hostOf(baseOf(PROVIDERS.ad23)))) {
    if (/^\/anime\/[a-z0-9-]+$/i.test(path)) {
      return { key: 'ad23', ref: cleanUrl(u), want: { ...want, season: 1 }, pageType: 'show', url: raw };
    }
    m = /^\/capitulo\/([a-z0-9-]+)-(?:ep|episodio)-(\d{1,4})$/i.exec(path)
      || /^\/capitulo\/([a-z0-9-]+)-(\d{1,2})x(\d{1,4})$/i.exec(path);
    if (m) {
      const n = Number(m[3] || m[2]) || 1;
      return {
        key: 'ad23', ref: `${baseOf(PROVIDERS.ad23)}/anime/${m[1]}/`,
        want: { movie: false, season: 1, episode: int(n, 1, 1, 9999) },
        pageType: 'episode', url: raw,
      };
    }
    if (u.searchParams.get('s')) {
      return { key: 'ad23', search: u.searchParams.get('s'), want, url: raw };
    }
    return { key: 'ad23', ref: raw, want, pageType: 'page', url: raw };
  }

  // Agregadores de embeds «nuevos» (Vimeus/TukiPlay/VideoAPI/TONPlayer):
  // tienen scraper propio con cabeceras de iframe y deep scan.
  const scraped = embedScraper.detect(raw);
  if (scraped) {
    return { key: 'scrape', provider: scraped, ref: raw, want, pageType: 'embed', url: raw };
  }

  return { key: 'embed', ref: raw, want, pageType: 'embed', url: raw };
}

function metaFor(key, pageUrl = '', extra = {}) {
  const def = PROVIDERS[key];
  const base = def ? baseOf(def) : (pageUrl ? originOf(pageUrl) : '');
  return {
    source: def ? def.label : '',
    audio: (def && def.audio) || 'Sub Español',
    referer: pageUrl || base,
    headers: { Referer: pageUrl || `${base}/` },
    ...extra,
  };
}

function mergeStreams(...lists) {
  const all = [];
  for (const list of lists) {
    for (const r of (Array.isArray(list) ? list : [])) {
      if (!r || !isSafeUrl(r.url) || (!isMediaUrl(r.url) && !['hls', 'video'].includes(r.format))) continue;
      all.push({
        ...r,
        format: r.format || (isHlsUrl(r.url) ? 'hls' : 'video'),
        ext: r.ext || mediaExt(r.url) || 'm3u8',
        quality: r.quality || qualityFromUrl(r.url),
        server: r.server || prettyServer(hostOf(r.url)),
      });
    }
  }
  return dm.dedupeMedia(all);
}

function emptyResult(input, error, provider = null, opts = {}) {
  return {
    ok: false,
    error,
    provider,
    input: redactSecrets(input || ''),
    requested: {
      movie: bool(opts.movie),
      season: int(opts.season, 1, 1, 99),
      episode: int(opts.episode, 1, 1, 9999),
      format: opts.format || 'all',
      deep: opts.deep !== false,
    },
    hls: [],
    mp4: [],
    streams: [],
    diag: { pages: 0, hls: 0, mp4: 0, ms: 0 },
  };
}

function finalize(input, provider, requested, streams, diag, error = null) {
  const hls = streams.filter((r) => r.format === 'hls');
  const mp4 = streams.filter((r) => r.format === 'video');
  const visible = requested.format === 'hls' ? hls
    : requested.format === 'mp4' ? mp4 : streams;
  return {
    ok: !!visible.length,
    error: error || (visible.length ? null : 'sin enlaces HLS/MP4 reproducibles'),
    provider,
    input: redactSecrets(input || ''),
    requested,
    hls,
    mp4,
    streams: visible,
    diag: {
      ...diag,
      hls: hls.length,
      mp4: mp4.length,
      ms: diag.ms || 0,
    },
  };
}

/** Un `ref` de búsqueda puede ser un slug (Mundo Donghua) o una URL completa. */
function refToUrl(key, ref) {
  const r = String(ref || '').trim();
  if (/^https?:\/\//i.test(r)) return r;
  if (key === 'mdh') return `${baseOf(PROVIDERS.mdh)}/donghua/${r.replace(/^\/+/, '')}`;
  if (key === 'ppd') return `${baseOf(PROVIDERS.ppd)}/${r.replace(/^\/+/, '')}`;
  if (key === 'ad23') return `${baseOf(PROVIDERS.ad23)}/anime/${r.replace(/^\/+/, '')}`;
  return r;
}

/**
 * Extrae HLS/MP4 de una URL. Nunca lanza: los errores vuelven en `error`.
 */
async function extractFromUrl(input, opts = {}) {
  const t0 = Date.now();
  const raw = String(input || '').trim();
  if (!raw) return emptyResult(raw, 'Falta la URL', null, opts);
  if (!isSafeUrl(raw)) return emptyResult(raw, 'URL no permitida (solo HTTP(S) público)', null, opts);

  const format = ['hls', 'mp4'].includes(String(opts.format || 'all')) ? String(opts.format) : 'all';
  // La propia URL ya declara si es película y qué capítulo es (p. ej.
  // /pelicula/… o /ver/<slug>/164). Solo los parámetros explícitos la pisan.
  const initial = detectProvider(raw, opts);
  const initialWant = initial.want || {};
  const requested = {
    movie: opts.movie != null ? bool(opts.movie) : bool(initialWant.movie),
    season: opts.season != null ? int(opts.season, 1, 1, 99) : int(initialWant.season, 1, 1, 99),
    episode: opts.episode != null ? int(opts.episode, 1, 1, 9999) : int(initialWant.episode, 1, 1, 9999),
    format,
    deep: opts.deep !== false,
  };

  // Atajo: la URL ya es el vídeo. No hay que descargar nada.
  if (isMediaUrl(raw) && isHttpUrl(raw)) {
    const hit = {
      url: raw,
      quality: qualityFromUrl(raw),
      ext: mediaExt(raw) || 'm3u8',
      format: isHlsUrl(raw) ? 'hls' : 'video',
    };
    const streams = mergeStreams([dm.mediaResult(hit, metaFor('', raw, { audio: opts.audio || '' }))]);
    const provider = { key: 'direct', label: 'Enlace directo', base: hostOf(raw) };
    return finalize(raw, provider, requested, streams, { pages: 0, reason: 'URL de vídeo directa', ms: Date.now() - t0 });
  }

  const fetchPage = opts.fetchPage || getPageFallback;
  const captured = [];
  const wrappedFetch = async (url, o = {}) => {
    const page = await fetchPage(url, o);
    if (page && page.body && captured.length < 16) {
      captured.push({ url: page.url || url, body: page.body });
    }
    return page;
  };

  const work = (async () => {
    let target = detectProvider(raw, {
      ...opts,
      movie: requested.movie,
      season: requested.season,
      episode: requested.episode,
    });
    let provider = target.key === 'scrape'
      ? { key: target.provider.key, label: target.provider.label, base: target.provider.origin }
      : target.key === 'embed' || target.key === 'unknown'
        ? { key: target.key, label: target.key === 'embed' ? 'Reproductor' : 'Desconocido', base: hostOf(raw) }
        : { key: target.key, label: PROVIDERS[target.key].label, base: baseOf(PROVIDERS[target.key]) };
    let streams = [];
    let providerDiag = null;
    const diag = { pages: 0, scannedPages: 0, reason: null };

    // Un buscador pegado directamente se convierte en la primera ficha.
    if (target.search) {
      const def = PROVIDERS[target.key];
      const hits = await def.mod.searchShows(target.search, { fetchPage: wrappedFetch });
      const hit = (target.want.movie ? hits.find((h) => h.kind === 'movie') : hits.find((h) => h.kind !== 'movie')) || hits[0];
      if (!hit) return finalize(raw, provider, requested, [], { ...diag, reason: 'sin fichas para esa búsqueda', ms: Date.now() - t0 });
      target = detectProvider(refToUrl(target.key, hit.ref || hit.url), { ...opts, ...target.want });
    }

    const meta = metaFor(target.key, raw, {
      audio: (target.want && target.want.audio) || opts.audio || undefined,
    });

    if (target.key === 'scrape') {
      const res = await embedScraper.scrape(raw, {
        fetchPage: wrappedFetch,
        deepBudget: opts.deepBudget || 6,
        timeoutMs: opts.timeoutMs || 12000,
        formats: format === 'all' ? ['hls', 'video'] : [format === 'hls' ? 'hls' : 'video'],
        audio: meta.audio,
        resolveEmbeds: opts.resolveEmbeds === true,
        debug: !!opts.debug,
      });
      streams = res.streams;
      provider = res.provider || provider;
      providerDiag = {
        reason: res.diag.reason,
        scannedPages: res.diag.pages,
        config: res.diag.config,
        visited: res.diag.visited,
        errors: res.diag.errors,
      };
      diag.reason = res.diag.reason;
      diag.pages = res.diag.pages;
      diag.scraper = {
        pages: res.diag.pages,
        config: res.diag.config,
        visited: res.diag.visited,
        errors: res.diag.errors,
      };
      if (target.provider.noScrape) {
        return finalize(raw, provider, requested, [], {
          ...diag, reason: res.diag.reason, ms: Date.now() - t0,
        });
      }
    } else if (target.container) {
      if (!target.container.id) {
        return finalize(raw, provider, requested, [], { ...diag, reason: 'contenedor sin id', ms: Date.now() - t0 });
      }
      const res = await animed23.readContainer(target.container.id, target.container.lang, wrappedFetch);
      const list = await dm.extractFromHtml(res.body, {
        pageUrl: res.url,
        meta: { ...meta, referer: res.url, headers: { Referer: `${animed23.playerBase()}/` } },
        resolveEmbeds: opts.resolveEmbeds !== false,
        deep: requested.deep,
        fetchPage: wrappedFetch,
        formats: format === 'all' ? ['hls', 'video'] : [format === 'hls' ? 'hls' : 'video'],
      });
      streams = list;
      providerDiag = list.diag;
      diag.reason = providerDiag && providerDiag.reason;
    } else if (target.key === 'embed' || target.key === 'unknown') {
      const page = await withTimeout(
        fetchPage(raw, { timeoutMs: 14000, referer: opts.referer || '' }),
        15000,
        'pagina'
      ).catch((e) => ({ error: e }));
      if (!page || page.error || !page.body) {
        return finalize(raw, provider, requested, [], {
          ...diag, reason: page && page.error ? page.error.message : 'no se pudo leer la página', ms: Date.now() - t0,
        });
      }
      captured.push({ url: page.url || raw, body: page.body });
      const list = await dm.extractFromHtml(page.body, {
        pageUrl: page.url || raw,
        meta,
        resolveEmbeds: opts.resolveEmbeds !== false,
        deep: requested.deep,
        fetchPage: wrappedFetch,
        formats: format === 'all' ? ['hls', 'video'] : [format === 'hls' ? 'hls' : 'video'],
      });
      streams = list;
      providerDiag = list.diag;
      diag.reason = providerDiag && providerDiag.reason;
    } else {
      const def = PROVIDERS[target.key];
      const list = await def.mod.getStreams(target.ref, target.want, {
        fetchPage: wrappedFetch,
        probe: !!opts.probe,
        deep: requested.deep,
      });
      streams = list;
      providerDiag = list && list.diag ? list.diag : null;
      diag.reason = providerDiag && providerDiag.reason;
    }

    // Segunda pasada sobre TODAS las páginas que se abrieron (ficha, capítulo,
    // contenedores, wrappers): el proveedor pudo no escanear alguna de ellas.
    // El scraper de embeds ya controla sus propias páginas/cabeceras.
    const extra = [];
    for (const page of (target.key === 'scrape' ? [] : captured.slice(0, 12))) {
      // eslint-disable-next-line no-await-in-loop
      const list = await dm.extractFromHtml(page.body, {
        pageUrl: page.url,
        meta: { ...meta, referer: page.url },
        resolveEmbeds: false,
        deep: false,
        formats: format === 'all' ? ['hls', 'video'] : [format === 'hls' ? 'hls' : 'video'],
        limit: 12,
      });
      extra.push(...list);
      diag.scannedPages += 1;
    }

    const merged = mergeStreams(streams, extra);
    diag.pages = captured.length;
    diag.provider = providerDiag || null;
    diag.ms = Date.now() - t0;
    return finalize(raw, provider, requested, merged, diag);
  })();

  try {
    return await withTimeout(work, Number(opts.budgetMs) || 35000, 'extractor');
  } catch (e) {
    log('extractor', redactSecrets(raw), redactSecrets(e.message));
    return emptyResult(raw, redactSecrets(e.message), null, { ...opts, ...requested });
  }
}

/**
 * Atajo por título: busca en una de las tres fuentes y extrae el primer hit.
 */
async function extractFromQuery(key, query, opts = {}) {
  const def = PROVIDERS[String(key || '').toLowerCase()];
  if (!def) return emptyResult(query, `Proveedor desconocido (usa ${NEW_PROVIDER_KEYS.join(', ')})`, null, opts);
  const q = String(query || '').trim();
  if (q.length < 2) return emptyResult(q, 'Búsqueda demasiado corta', null, opts);
  const fetchPage = opts.fetchPage || getPageFallback;
  let hits;
  try {
    hits = await def.mod.searchShows(q, { fetchPage });
  } catch (e) {
    return emptyResult(q, e.message, { key: def.key, label: def.label, base: baseOf(def) }, opts);
  }
  const hit = (bool(opts.movie) ? hits.find((h) => h.kind === 'movie') : hits.find((h) => h.kind !== 'movie')) || hits[0];
  if (!hit) {
    return emptyResult(q, 'Sin coincidencias', { key: def.key, label: def.label, base: baseOf(def) }, opts);
  }
  return extractFromUrl(refToUrl(def.key, hit.ref || hit.url), {
    ...opts,
    fetchPage,
    movie: bool(opts.movie),
    season: opts.season,
    episode: opts.episode,
  });
}

module.exports = {
  PROVIDERS,
  NEW_PROVIDER_KEYS,
  detectProvider,
  isSafeUrl,
  isPrivateHost,
  refToUrl,
  mergeStreams,
  extractFromUrl,
  extractFromQuery,
  extractFromHtml: dm.extractFromHtml,
};
