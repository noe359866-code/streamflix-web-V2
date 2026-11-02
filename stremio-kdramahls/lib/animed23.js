'use strict';

/**
 * AnimeD23 (https://animed23.com) — anime subtitulado / latino / castellano,
 * sobre WordPress con un tema propio ("D23"). Series, películas, OVAs.
 *
 * Rutas (verificadas en vivo, 2026-11):
 *
 *   buscador   /?s=<texto>                       -> tarjetas /anime/<slug>/
 *   ficha      /anime/<slug>/                    -> /capitulo/<slug>-ep-<n>/
 *   capítulo   /capitulo/<slug>-ep-<n>/          -> "Abrir reproductor"
 *   reproductor https://animed23.online/container.php?id=D23-XXXXXXXXXXXX&open=1
 *   idioma     …/container.php?id=D23-…&open=1&lang=SUB|LAT|CAST
 *
 * El capítulo NO publica un `.m3u8`: enlaza al contenedor del reproductor, que
 * primero pregunta el idioma (SUB / LAT / CAST) y después lista un servidor de
 * vídeo por calidad. Ese servidor es **Byse** (`bysesukior.com/d/<id>`), cuya
 * API entrega HLS y `resolvers.js` ya resuelve. Los demás enlaces de la misma
 * página son de descarga (MEGA, Gofile, Fireload): no se pueden reproducir en
 * Stremio y se ignoran.
 *
 * Si el contenedor devuelve un `.mp4`/`.webm` directo (o el capítulo publica
 * uno), también se entrega: Stremio lo reproduce con su reproductor nativo.
 */

const { getPageFallback } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const dm = require('./directMedia');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, isHlsUrl, isAdUrl,
  qualityFromUrl, prettyServer, log, tagDiag,
} = require('./util');

const SOURCE = 'AnimeD23';
const KEY = 'ad23';

function base() {
  return String(process.env.ANIMED23_BASE || 'https://animed23.com').replace(/\/+$/, '');
}

/** El reproductor vive en otro dominio (contenedor + servidores). */
function playerBase() {
  return String(process.env.ANIMED23_PLAYER || 'https://animed23.online').replace(/\/+$/, '');
}

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const streamCache = new Cache(10 * 60 * 1000, 200);

/** Hosts que solo ofrecen descarga (no hay player embebible). */
const DOWNLOAD_HOST = /(mega\.nz|mega\.co\.nz|gofile\.io|fireload\.com|pixeldrain|1fichier|uptobox|mediafire|krakenfiles|drop\.download|buzzheavier|workers\.dev)/i;
const SKIP_HOST = /(google|gstatic|doubleclick|googletagmanager|google-analytics|facebook|twitter|telegram|whatsapp|instagram|tiktok|cloudflare|cdn-cgi|gravatar|wp\.com|youtube|twitch)/i;
const DIRECT_MEDIA = /\.(?:mp4|m4v|mkv|webm|mov)(?:[?#]|$)/i;

/** Idioma del contenedor -> etiqueta de audio del addon. */
const LANGS = { SUB: 'Sub Español', LAT: 'Latino', CAST: 'Castellano' };

function audioForLang(lang) {
  return LANGS[String(lang || '').toUpperCase()] || 'Sub Español';
}

function cleanTitle(raw) {
  let t = decodeHtml(String(raw || '')).trim();
  t = stripTags(t).replace(/\s+/g, ' ').trim();
  t = t.replace(/\s*[-–|]\s*animed23.*$/i, '');
  return t.slice(0, 160);
}

function normalizeRef(ref) {
  const r = String(ref || '');
  if (/^https?:\/\//i.test(r)) return r;
  return absoluteUrl(r, `${base()}/`) || `${base()}/${r.replace(/^\/+/, '')}`;
}

// ---------------------------------------------------------------------------
// Buscador
// ---------------------------------------------------------------------------

/**
 * Tarjetas del buscador: `<a href="https://animed23.com/anime/<slug>/">` con la
 * carátula (`i0.wp.com/...`) y el título en `title`, en el `alt` o en un
 * encabezado del bloque. Tras los resultados el tema añade un bloque de
 * recomendaciones ("Quizás te interese") que se corta.
 */
function parseSearch(html, pageUrl = '') {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const baseUrl = pageUrl || `${base()}/`;
  const cut = /Quiz[áa]s te interese/i.exec(s);
  const body = cut && cut.index > 200 ? s.slice(0, cut.index) : s;

  const re = /<a\b([^>]*)>([\s\S]{0,2000}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(body)) !== null) {
    const attrs = m[1] || '';
    const href = (/\bhref=["']([^"']+)["']/i.exec(attrs) || [])[1];
    if (!href) continue;
    const url = absoluteUrl(String(href).replace(/&amp;/g, '&'), baseUrl);
    if (!url) continue;
    let path = '';
    try { path = new URL(url).pathname; } catch (_) { continue; }
    // Solo fichas de anime; el catálogo (/anime/, /anime/?…) y el episodio
    // (/capitulo/…) no son candidatos.
    const hit = /^\/anime\/([a-z0-9][a-z0-9-]*)\/?$/i.exec(path);
    if (!hit) continue;
    const slug = hit[1];
    if (seen.has(slug)) continue;
    const inner = m[2] || '';
    const title = cleanTitle(
      (/\btitle=["']([^"']+)["']/i.exec(attrs) || [])[1]
      || (/<img\b[^>]*\balt=["']([^"']+)["']/i.exec(inner) || [])[1]
      || (/<h[1-4][^>]*>([\s\S]{0,200}?)<\/h[1-4]>/i.exec(inner) || [])[1]
      || ''
    ) || slug.replace(/-/g, ' ');
    if (!title) continue;
    let poster = '';
    for (const img of inner.matchAll(/<img\b[^>]*>/gi)) {
      for (const a of img[0].matchAll(/\b(?:data-src|data-lazy-src|src)=["']?([^"'\s>]+)["']?/gi)) {
        if (/^data:/i.test(a[1])) continue;
        poster = absoluteUrl(a[1], url) || poster;
      }
    }
    const text = stripTags(inner);
    const year = (/\b((?:19|20)\d{2})\b/.exec(text) || [])[1];
    seen.add(slug);
    out.push({
      title,
      ref: url,
      url,
      slug,
      poster,
      kind: 'series',
      year: year ? Number(year) : null,
    });
  }
  return out.slice(0, 30);
}

async function searchShows(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const fetchPage = opts.fetchPage || getPageFallback;
  return searchCache.getOrSet(`${KEY}:s:${q.toLowerCase()}`, async () => {
    const url = `${base()}/?s=${encodeURIComponent(q)}`;
    const page = await fetchPage(url, { timeoutMs: 12000, referer: `${base()}/` });
    return parseSearch(page.body, page.url || url);
  });
}

// ---------------------------------------------------------------------------
// Ficha / episodios
// ---------------------------------------------------------------------------

/** Número de episodio a partir de la URL del capítulo. */
function episodeNumberFromUrl(url) {
  const s = String(url || '');
  const m = /-ep(?:isodio)?-(\d{1,4})(?:[/?#]|$)/i.exec(s)
    || /-(\d{1,2})x(\d{1,4})(?:[/?#]|$)/i.exec(s)
    || /\/capitulo\/[^/]*?-(\d{1,4})(?:[/?#]|$)/i.exec(s);
  if (!m) return null;
  return Number(m[2] || m[1]) || null;
}

/**
 * Episodios de la ficha: enlaces a `/capitulo/<slug>/`. El número sale de
 * `-ep-<n>` (también acepta `-episodio-<n>` / `-<S>x<E>`), y como último
 * recurso de un `data-ep` o del texto "EP 12".
 */
function parseEpisodes(html) {
  const s = String(html || '');
  const eps = [];
  const seen = new Set();
  const re = /<a\b([^>]*)>([\s\S]{0,400}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const href = (/\bhref=["']([^"']+)["']/i.exec(m[1] || '') || [])[1];
    if (!href || !/\/capitulo\//i.test(href)) continue;
    const url = absoluteUrl(href, `${base()}/`);
    if (!url) continue;
    const key = url.split('#')[0];
    if (seen.has(key)) continue;
    const attrEp = (/\bdata-(?:ep|episodio|numero)=["']?(\d{1,4})/i.exec(m[1] || []) || [])[1];
    const textEp = /\bEP\.?\s*(\d{1,4})\b/i.exec(stripTags(m[2] || ''));
    const number = Number(attrEp || episodeNumberFromUrl(url) || (textEp && textEp[1]));
    if (!number) continue;
    seen.add(key);
    eps.push({ season: 1, episode: number, url });
  }
  eps.sort((a, b) => a.episode - b.episode);
  return eps;
}

function parseMeta(html, ref) {
  const s = String(html || '');
  const title = cleanTitle(
    (/(?:property|name)=["']og:title["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1]
    || (/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/i.exec(s) || [])[1]
    || ''
  ).replace(/\s+(?:sub|lat|cast)\s+espa[ñn]ol.*$/i, '');
  const poster = absoluteUrl(
    (/(?:property|name)=["']og:image["'][^>]*content=["']([^"']+)/i.exec(s) || [])[1] || '',
    `${base()}/`
  ) || '';
  return {
    title,
    poster,
    kind: 'series',
    episodes: parseEpisodes(s),
  };
}

async function getMeta(ref, opts = {}) {
  const url = normalizeRef(ref);
  const key = `${KEY}:m:${url}`;
  const cached = metaCache.get(key);
  if (cached) return cached;
  const fetchPage = opts.fetchPage || getPageFallback;
  const page = await fetchPage(url, { timeoutMs: 14000, referer: `${base()}/` });
  const meta = { ...parseMeta(page.body, ref), url };
  if (meta.title || meta.episodes.length) metaCache.set(key, meta);
  return meta;
}

// ---------------------------------------------------------------------------
// Reproductores
// ---------------------------------------------------------------------------

/**
 * IDs del contenedor (`D23-XXXXXXXXXXXXXXXX`) enlazados desde el capítulo.
 * El tema los pone en el botón "Abrir reproductor" como
 * `https://animed23.online/container.php?id=D23-…&open=1`.
 */
function parseContainers(html) {
  const s = String(html || '').replace(/\\\//g, '/');
  const out = [];
  const seen = new Set();
  const re = /(?:https?:\/\/)?(?:[\w.-]*animed23\.online)?\/container\.php\?id=([A-Za-z0-9_-]{3,64})/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.slice(0, 3);
}

/** Idiomas disponibles en el contenedor (SUB / LAT / CAST). */
function parseLangs(html, pageUrl = '') {
  const s = String(html || '').replace(/&amp;/g, '&');
  const out = [];
  const seen = new Set();
  const re = /[?&]lang=(SUB|LAT|CAST)\b/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const lang = m[1].toUpperCase();
    if (seen.has(lang)) continue;
    seen.add(lang);
    out.push(lang);
  }
  if (!out.length && /id=["']lang|Selecciona el idioma/i.test(s)) {
    // El contenedor existe pero no ofreció idiomas: se usa el de por defecto.
    return [];
  }
  return out;
}

/**
 * Servidores del contenedor. Cada uno es un enlace con la forma
 * `<a href="https://bysesukior.com/d/…" title="Byse · 1080p">`; el servidor y
 * la calidad viajan en el `title` (o en el `alt` de la imagen del logo).
 * Se descartan MEGA/Gofile/Fireload: son descargas, no reproductores.
 */
function parseServers(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const out = [];
  const seen = new Set();
  const re = /<a\b([^>]*)>([\s\S]{0,600}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(s)) !== null) {
    const attrs = m[1] || '';
    const href = (/\bhref=["']([^"']+)["']/i.exec(attrs) || [])[1];
    if (!href) continue;
    const url = absoluteUrl(decodeHtml(href).replace(/&amp;/g, '&'), pageUrl || `${playerBase()}/`);
    if (!url || !/^https?:\/\//i.test(url)) continue;
    if (SKIP_HOST.test(url) || isAdUrl(url)) continue;
    const known = /\.(?:mp4|m4v|mkv|webm|mov)(?:[?#]|$)/i.test(url)
      || /\.m3u8(?:[?#]|$)/i.test(url)
      || /(byse|filemoon|streamwish|strwish|vidhide|voe|ok\.ru|lulu|vidara|streamtape|dood|mixdrop|filelions|vidguard)/i.test(url);
    if (!known) continue;
    // Un enlace de descarga no es reproducible aunque acabe en `.mp4`:
    // Fireload devuelve "File is not publicly available", MEGA/Gofile piden
    // sesión y el player de Stremio no puede seguirlos.
    if (DOWNLOAD_HOST.test(url)) continue;
    const key = url.split('#')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    const titleAttr = (/\btitle=["']([^"']+)["']/i.exec(attrs) || [])[1]
      || (/<img\b[^>]*\balt=["']([^"']+)["']/i.exec(m[2] || '') || [])[1]
      || '';
    const label = decodeHtml(titleAttr);
    const server = stripTags(String(label).split(/[·|]/)[0]) || prettyServer(hostOf(url));
    const quality = (/[·|]\s*(4k|\d{3,4}\s*p)/i.exec(label) || [])[1] || qualityFromUrl(url);
    out.push({
      url,
      server,
      quality: quality ? String(quality).toLowerCase().replace(/\s+/g, '') : 'Auto',
      direct: DIRECT_MEDIA.test(url) && !/(byse|filemoon|streamwish|vidhide|voe|ok\.ru|lulu|vidara|streamtape)/i.test(url),
    });
  }
  return out.slice(0, 12);
}

/** Elige el capítulo pedido; en películas/OVAs usa el primero. */
function pickEpisode(meta, want = {}) {
  const eps = (meta && meta.episodes) || [];
  const episode = Number(want.episode) || 1;
  if (want.movie) return eps[0] || null;
  return eps.find((e) => e.episode === episode) || null;
}

/**
 * Lee un contenedor (ya con idioma) y devuelve los embeds reproducibles.
 */
async function readContainer(id, lang, fetchPage) {
  const url = `${playerBase()}/container.php?id=${encodeURIComponent(id)}&open=1`
    + (lang ? `&lang=${encodeURIComponent(lang)}` : '');
  const page = await fetchPage(url, { timeoutMs: 12000, referer: `${base()}/` });
  const body = page.body || '';
  return { url: page.url || url, body, servers: parseServers(body, page.url || url), bytes: body.length };
}

/**
 * @param {string} ref  URL de la ficha devuelta por `searchShows`
 * @param {object} want { movie, season, episode }
 * @param {object} opts { probe, fetchPage, meta }
 * @returns {Promise<Array>} HLS/MP4 + `.diag`
 */
async function getStreams(ref, want = {}, opts = {}) {
  const fetchPage = opts.fetchPage || getPageFallback;
  const diag = {
    site: KEY, ref: ref || null, want, episode: null, containers: 0,
    langs: [], servers: 0, hls: 0, media: 0, reason: null,
  };
  const meta = opts.meta || await getMeta(ref, opts).catch((e) => {
    diag.metaError = e.message;
    return { episodes: [], url: normalizeRef(ref) };
  });

  let ep = pickEpisode(meta, want);
  if (!ep && meta && meta.episodes && meta.episodes.length && !want.movie) {
    // Sin episodio exacto: se prueba el mismo número por URL determinista.
    const slug = (/\/(?:anime)\/([a-z0-9-]+)/i.exec(String(ref)) || [])[1];
    const number = Number(want.episode) || 1;
    if (slug) ep = { season: 1, episode: number, url: `${base()}/capitulo/${slug}-ep-${number}/` };
  }
  if (!ep || !ep.url) {
    diag.reason = 'episodio no listado';
    return tagDiag([], diag);
  }
  diag.episode = ep.url;

  const cacheKey = `${KEY}:st:${ep.url}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  let body = '';
  try {
    const page = await fetchPage(ep.url, { timeoutMs: 14000, referer: meta.url || normalizeRef(ref) });
    body = page.body || '';
    diag.bytes = body.length;
    diag.finalUrl = page.url || ep.url;
  } catch (e) {
    diag.pageError = e.message;
    log(KEY, `capítulo ${ep.url}:`, e.message);
    return tagDiag([], diag);
  }

  const out = [];
  const mediaMeta = {
    source: SOURCE,
    audio: 'Sub Español',
    referer: diag.finalUrl || ep.url,
    headers: { Referer: `${playerBase()}/` },
  };

  // 1) Extractor compartido: HLS + MP4 en el capítulo (HTML, packer, atob…).
  //    Los hosts de descarga (MEGA/Gofile/Fireload) quedan fuera.
  const chapterHits = dm.collectMedia(dm.scanTexts(body), diag.finalUrl || ep.url, {
    limit: 12,
    skipHost: DOWNLOAD_HOST,
  });
  for (const hit of chapterHits) out.push(dm.mediaResult(hit, mediaMeta));
  diag.scanned = chapterHits.length;

  // 2) Contenedor(es) del reproductor -> idiomas -> servidores
  const containers = parseContainers(body);
  diag.containers = containers.length;
  const embeds = [];
  const audios = new Map();

  for (const id of containers) {
    let basePage;
    try {
      // eslint-disable-next-line no-await-in-loop
      basePage = await readContainer(id, '', fetchPage);
    } catch (e) {
      log(KEY, `contenedor ${id}:`, e.message);
      continue;
    }
    // El contenedor sin idioma solo pregunta el idioma; su HTML lista los
    // disponibles (SUB/LAT/CAST). Si no los lista, se prueba SUB.
    const langs = parseLangs(basePage.body, basePage.url);
    const wanted = langs.length ? langs : ['SUB'];
    diag.langs.push(...wanted.map((l) => `${id}:${l}`));

    // El contenedor base también puede publicar ya un HLS/MP4: se escanea con
    // el mismo extractor, no solo con el parser de enlaces <a>.
    const baseHits = dm.collectMedia(dm.scanTexts(basePage.body), basePage.url, {
      limit: 12,
      skipHost: DOWNLOAD_HOST,
    });
    for (const hit of baseHits) out.push(dm.mediaResult(hit, { ...mediaMeta, referer: basePage.url }));
    diag.scanned += baseHits.length;

    for (const lang of wanted.slice(0, 3)) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const res = await readContainer(id, lang, fetchPage);
        const containerHits = dm.collectMedia(dm.scanTexts(res.body), res.url, {
          limit: 12,
          skipHost: DOWNLOAD_HOST,
        });
        for (const hit of containerHits) {
          out.push(dm.mediaResult(hit, {
            ...mediaMeta,
            audio: audioForLang(lang),
            referer: res.url,
          }));
        }
        diag.scanned += containerHits.length;
        for (const srv of res.servers) {
          if (srv.direct) {
            // El mismo MP4 aparece en cada idioma: se entrega una sola vez.
            if (!out.some((r) => r.url === srv.url)) {
              out.push({
                kind: 'video',
                url: srv.url,
                quality: srv.quality,
                audio: audioForLang(lang),
                source: SOURCE,
                server: srv.server,
              });
            }
            continue;
          }
          embeds.push({ url: srv.url, server: srv.server, quality: srv.quality, audio: audioForLang(lang), referer: res.url });
          audios.set(srv.url, audioForLang(lang));
        }
      } catch (e) {
        log(KEY, `contenedor ${id} lang=${lang}:`, e.message);
      }
    }
  }

  // Si el capítulo no enlaza ningún contenedor, se intentan los iframes que
  // publique directamente (webs espejo, cambios de tema…).
  if (!containers.length) {
    for (const m of String(body).matchAll(/<iframe\b[^>]*\b(?:data-src|src)=["']([^"']+)["']/gi)) {
      const url = absoluteUrl(m[1], diag.finalUrl || ep.url);
      if (!url || SKIP_HOST.test(url) || isAdUrl(url) || hostOf(url) === hostOf(base())) continue;
      if (!/^https?:\/\//i.test(url)) continue;
      embeds.push({ url, server: prettyServer(hostOf(url)), audio: 'Sub Español', referer: ep.url });
    }
  }

  diag.servers = embeds.length + out.length;
  if (embeds.length) {
    const list = await resolveEmbedList(embeds, {
      referer: diag.finalUrl || ep.url,
      concurrency: 3,
      budgetMs: 18000,
      probe: !!opts.probe,
    }).catch(() => []);
    if (opts.probe && list.diag) diag.resolve = list.diag;
    const seen = new Set(out.map((r) => r.url));
    for (const r of list) {
      if (!r || !r.url) continue;
      const key = String(r.url).toLowerCase().split('#')[0];
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ...r,
        kind: isHlsUrl(r.url) ? undefined : 'video',
        quality: r.quality || qualityFromUrl(r.url),
        audio: r.audio || 'Sub Español',
        source: SOURCE,
        server: r.server || prettyServer(hostOf(r.url)),
        headers: r.headers || { Referer: `${playerBase()}/` },
      });
    }
  }

  // El mismo HLS/MP4 suele repetirse en el HTML del contenedor, en el <a> del
  // servidor y en la respuesta del resolver: una sola entrada por URL.
  const results = dm.dedupeMedia(out);
  diag.hls = results.filter((r) => isHlsUrl(r.url)).length;
  diag.media = results.filter((r) => !isHlsUrl(r.url)).length;
  if (!results.length) {
    diag.reason = containers.length
      ? 'el reproductor no publicó ningún enlace reproducible'
      : 'capítulo sin reproductor enlazado';
  }
  tagDiag(results, diag);
  if (results.length) streamCache.set(cacheKey, results);
  return results;
}

module.exports = {
  SOURCE,
  KEY,
  base,
  playerBase,
  normalizeRef,
  audioForLang,
  parseSearch,
  searchShows,
  episodeNumberFromUrl,
  parseEpisodes,
  parseMeta,
  getMeta,
  parseContainers,
  parseLangs,
  parseServers,
  readContainer,
  pickEpisode,
  getStreams,
  searchCache,
  metaCache,
  streamCache,
};
