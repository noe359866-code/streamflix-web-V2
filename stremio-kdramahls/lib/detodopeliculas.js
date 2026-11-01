'use strict';

/**
 * DeTodoPelículas (https://detodopeliculas.nu)
 *
 * WordPress + tema Dooplay (con bastantes personalizaciones). A diferencia de
 * los sitios de doramas, aquí SÍ hay películas, así que la fuente es la única
 * que responde también a `type: movie`.
 *
 * Rutas
 *   búsqueda  /?s=<texto>
 *   película  /pelicula/<slug>/
 *   serie     /serie/<slug>/            (+ ?ep_season=N para cada temporada)
 *   episodio  /episodio/<slug>/         (el slug NO lleva SxE: se saca del
 *                                        listado de la ficha)
 *
 * Reproductores
 *
 *   1) Dooplay clásico: la página trae las opciones ya pintadas
 *        <li class="dooplay_player_option" data-post="596" data-nume="1" data-type="movie">
 *          <span class="title">Opción 1</span><span class="server">Filemoon</span>
 *          <img src="…/lat.png">
 *        </li>
 *      y el embed se pide al tema con el id del post:
 *        GET  /wp-json/dooplayer/v2/<post>/<type>/<nume>   -> { embed_url }
 *        POST /wp-admin/admin-ajax.php  action=doo_player_ajax&post&nume&type
 *
 *   2) Build nueva con player propio en JavaScript (“Cargando vídeo…”,
 *      “Servidor 1…7”, pestañas Latino/Subtitulado): el HTML no trae ni un
 *      embed y las fuentes salen de `dtp/app/v1/sources/<id>`, una ruta
 *      firmada con HMAC. Ahí se busca el id del post por la API de WordPress
 *      (`/wp/v2/{movies,tvshows,episodes}?slug=`) y se intenta igualmente el
 *      reproductor del tema; si tampoco hay suerte, `diag.player === 'js'` y
 *      el motivo quedan en `/debug` (nada de vacíos silenciosos).
 *
 * ⚠️ Cloudflare: detodopeliculas.nu responde un *managed challenge* (403,
 * "Just a moment…") a IPs de datacenter —comprobado desde GitHub Actions—.
 * Desde una IP residencial (o con un reader/proxy que resuelva el reto) los
 * enlaces funcionan. Por eso, cuando se detecta el reto se devuelve un motivo
 * explícito en el diagnóstico en vez de "sin coincidencias".
 */

const { getPage, getPageFallback, postForm } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList, collectM3u8 } = require('./resolvers');
const { extractEmbeds } = require('./embeds');
const {
  stripTags, decodeHtml, absoluteUrl, hostOf, pMap,
  qualityFromUrl, prettyServer, DESKTOP_UA, isHlsUrl, log, tagDiag,
} = require('./util');

const SOURCE = 'DeTodoPelículas';

/** Base configurable (DTP_BASE) por si cambian de dominio o hay espejo. */
function base() {
  return String(process.env.DTP_BASE || 'https://detodopeliculas.nu').replace(/\/+$/, '');
}

const SITE = {
  key: 'dtp',
  label: SOURCE,
  get base() { return base(); },
  searchPath: '/?s={q}',
  moviePath: '/pelicula/{slug}/',
  seriesPath: '/serie/{slug}/',
  episodePath: '/episodio/{slug}/',
};

/** Cabeceras extra opcionales (p. ej. Cookie con `cf_clearance`). */
function extraHeaders() {
  const h = {};
  const ua = String(process.env.DTP_UA || '').trim();
  const cookie = String(process.env.DTP_COOKIE || '').trim();
  if (ua) h['User-Agent'] = ua;
  if (cookie) h.Cookie = cookie;
  return h;
}

/**
 * Cortacircuitos propio: si el sitio (incluidos los readers) responde con el
 * reto de Cloudflare, se deja de intentar unos minutos. Sin esto cada consulta
 * gastaría el presupuesto del pipeline en timeouts que ya sabemos que fallan.
 */
const BREAKER_MS = Number(process.env.DTP_BREAKER_MS || 10 * 60 * 1000);
const breaker = { until: 0, why: '' };

function breakerOpen() {
  return breaker.until > Date.now();
}

function tripBreaker(reason) {
  breaker.until = Date.now() + BREAKER_MS;
  breaker.why = reason;
}

function resetBreaker() {
  breaker.until = 0;
  breaker.why = '';
}

function breakerError() {
  const e = new Error(breaker.why || `${SOURCE}: sitio bloqueado temporalmente`);
  e.challenge = true;
  return e;
}

/**
 * Los lectores públicos (r.jina.ai y compañía) NO pasan el managed challenge
 * de este sitio, y cada intento cuesta segundos del presupuesto del pipeline.
 * Por defecto se va directo y, si el fallo es un reto, se corta ahí.
 * `DTP_READERS=1` fuerza el camino con lectores (útil con un reader capaz).
 */
const READERS_FORCED = process.env.DTP_READERS === '1';

async function fetchPage(url, opts = {}) {
  const { referer = `${base()}/`, timeoutMs = 10000, headers = {} } = opts;
  const h = { ...extraHeaders(), ...headers };
  if (READERS_FORCED) return getPageFallback(url, { referer, timeoutMs, headers: h });
  try {
    return await getPage(url, { referer, timeoutMs, headers: h });
  } catch (e) {
    if (isChallengeError(e)) throw e;
    // 5xx/timeout del hosting (no del reto): ahí un lector sí puede ayudar.
    return getPageFallback(url, { referer, timeoutMs, headers: h });
  }
}

const searchCache = new Cache(10 * 60 * 1000, 200);
const metaCache = new Cache(30 * 60 * 1000, 300);
const epUrlCache = new Cache(30 * 60 * 1000, 1000); // `serie:slug:S:E` -> URL

// ---------------------------------------------------------------------------
// Helpers de HTML
// ---------------------------------------------------------------------------

const CONTENT_PATH_RE = /(?:^|\/)(pelicula|serie)\/([a-z0-9][a-z0-9-]*)/i;

/** `https://sitio/serie/breaking-bad/` -> { kind:'series', slug:'breaking-bad' }. */
function parseContentHref(href, siteBase = base()) {
  const raw = String(href || '').trim();
  if (!raw || /^(javascript|data|mailto):/i.test(raw)) return null;
  const abs = absoluteUrl(raw, siteBase);
  if (!abs) return null;
  let path = '';
  try { path = new URL(abs).pathname; } catch (_) { return null; }
  const m = CONTENT_PATH_RE.exec(path);
  if (!m) return null;
  return { kind: m[1].toLowerCase() === 'pelicula' ? 'movie' : 'series', slug: m[2].toLowerCase() };
}

/** `{ slug, kind }` -> ref `serie/breaking-bad` / `pelicula/escalera-al-infierno`. */
function makeRef(kind, slug) {
  return `${kind === 'movie' ? 'pelicula' : 'serie'}/${String(slug || '').toLowerCase()}`;
}

/** Acepta `serie/slug`, `pelicula/slug`, `slug` o `{ ref }`. */
function normalizeRef(ref, fallbackKind = 'series') {
  if (ref && typeof ref === 'object') {
    const kind = ref.kind === 'movie' ? 'movie' : (ref.kind === 'series' ? 'series' : fallbackKind);
    return { kind, slug: String(ref.slug || ref.ref || '').toLowerCase() };
  }
  const raw = String(ref || '').trim();
  const m = /^(?:https?:\/\/[^/]+)?\/?(pelicula|serie)\/([a-z0-9][a-z0-9-]*)/i.exec(raw);
  if (m) return { kind: m[1].toLowerCase() === 'pelicula' ? 'movie' : 'series', slug: m[2].toLowerCase() };
  return { kind: fallbackKind, slug: raw.toLowerCase().replace(/^\/+|\/+$/g, '') };
}

function pageUrlFor({ kind, slug }) {
  const b = base();
  return kind === 'movie'
    ? `${b}/pelicula/${slug}/`
    : `${b}/serie/${slug}/`;
}

function episodeUrlFor(slug) {
  return `${base()}/episodio/${slug}/`;
}

/** Primer `<img>` de un trozo de HTML: src/data-src/data-lazy-src. */
function firstImage(html) {
  const tag = (/<img\b[^>]*>/i.exec(String(html || '')) || [])[0];
  if (!tag) return '';
  const m = /\b(?:data-lazy-src|data-src|srcset|src)\s*=\s*"([^"]+)"/i.exec(tag)
    || /\b(?:data-lazy-src|data-src|srcset|src)\s*=\s*'([^']+)'/i.exec(tag);
  if (!m) return '';
  const value = decodeHtml(m[1]).split(/\s+/)[0];
  return value && !/^data:/i.test(value) ? value : '';
}

/** Qué idioma anuncia una opción/etiqueta. */
function langOfLabel(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(?:lat|latino|latina|mx|méxico|mexico)\b/.test(t) || /lat\.png|mx\.png/.test(t)) return 'Latino';
  if (/\b(?:cast|castellano|español|espanol|esp|es)\b/.test(t) || /\bes\.png|cas\.png/.test(t)) return 'Castellano';
  if (/\bsub|subtitulad|\bvose\b|\bspa\b/.test(t) || /sub\.png/.test(t)) return 'Subtitulado';
  return '';
}

/** "1×3", "1x3", "T1 E3"… -> { season, episode }. */
function numerandoOf(text) {
  const s = String(text || '');
  const m = /(\d{1,2})\s*[×xX]\s*(\d{1,4})/.exec(s);
  if (!m) return null;
  const season = Number(m[1]);
  const episode = Number(m[2]);
  if (!Number.isFinite(season) || !Number.isFinite(episode)) return null;
  if (season < 1 || season > 60 || episode < 0 || episode > 3000) return null;
  return { season, episode };
}

// ---------------------------------------------------------------------------
// Buscador
// ---------------------------------------------------------------------------

/**
 * Resultados de `/?s=` (y de los widgets de portada, si aparecen).
 * Devuelve [{ slug, kind, ref, title, year, poster }].
 */
function parseSearchResults(html, siteBase = base()) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const anchorRe = /<a\b([^>]*)>([\s\S]{0,700}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = anchorRe.exec(src)) !== null) {
    const attrs = m[1];
    const href = (/\bhref\s*=\s*"([^"]*)"/i.exec(attrs) || /\bhref\s*=\s*'([^']*)'/i.exec(attrs) || [])[1];
    const hit = parseContentHref(href, siteBase);
    if (!hit) continue;
    const key = `${hit.kind}:${hit.slug}`;
    if (seen.has(key)) continue;

    const inner = m[2];
    const titleAttr = decodeHtml((/\btitle\s*=\s*"([^"]*)"/i.exec(attrs) || /\btitle\s*=\s*'([^']*)'/i.exec(attrs) || [])[1] || '').trim();
    const heading = stripTags((/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(inner) || [])[1] || '');
    const alt = decodeHtml((/\balt\s*=\s*"([^"]*)"/i.exec(inner) || [])[1] || '').trim();
    // Texto del ancla: "Título ★8.4·2026·Serie" -> se queda la 1ª línea útil
    const textTitle = stripTags(inner)
      .split(/\n|·/)
      .map((s) => s.replace(/^★?\s*\d+(?:[.,]\d+)?\s*/, '').trim())
      .find((s) => s && !/^(?:ver|serie|series|pel[íi]cula|peliculas|películas|hd|latino)$/i.test(s)
        && !/^(?:19|20)\d{2}$/.test(s)) || '';

    const title = heading || titleAttr || alt || textTitle || hit.slug.replace(/-/g, ' ');
    if (!title) continue;

    // Año: dentro del ancla o en los ~240 chars siguientes (metadatos de la tarjeta)
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 240);
    const yearMatch = /\b((?:19|20)\d{2})\b/.exec(`${inner} ${after}`);

    const poster = firstImage(inner) || firstImage(src.slice(m.index, m.index + 600));

    seen.add(key);
    out.push({
      ...hit,
      ref: makeRef(hit.kind, hit.slug),
      title,
      year: yearMatch ? Number(yearMatch[1]) : null,
      poster: poster ? absoluteUrl(poster, siteBase) : undefined,
    });
    if (out.length >= 24) break;
  }
  return out;
}

async function searchShows(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const key = q.toLowerCase();
  return searchCache.getOrSet(`dtp:search:${key}`, async () => {
    if (breakerOpen()) throw breakerError();
    const url = `${base()}/?s=${encodeURIComponent(q)}`;
    let page;
    try {
      page = await fetchPage(url, { referer: `${base()}/`, timeoutMs: 8000 });
    } catch (e) {
      if (isChallengeError(e)) {
        const reason = challengeReason(e);
        tripBreaker(reason);
        const err = new Error(reason);
        err.challenge = true;
        throw err;
      }
      throw e;
    }
    const hits = parseSearchResults(page.body, base());
    // Si el tema cambió el buscador, se intenta la API de WordPress (misma
    // información: id + URL + tipo) antes de darse por vencido.
    if (hits.length) return hits.slice(0, 12);
    try {
      const api = await fetchPage(
        `${base()}/?rest_route=/wp/v2/search&search=${encodeURIComponent(q)}&per_page=10`,
        { referer: `${base()}/`, timeoutMs: 8000, headers: { Accept: 'application/json, */*' } }
      );
      const list = JSON.parse(api.body);
      if (!Array.isArray(list)) return [];
      return list.map((item) => {
        const parsed = parseContentHref(item && item.url, base());
        if (!parsed) return null;
        const title = stripTags((item.title && (item.title.rendered || item.title)) || '');
        return {
          ...parsed,
          ref: makeRef(parsed.kind, parsed.slug),
          title: title || parsed.slug.replace(/-/g, ' '),
          year: null,
          poster: undefined,
        };
      }).filter(Boolean).slice(0, 10);
    } catch (e) {
      log(SOURCE, 'REST de búsqueda falló:', e.message);
      return hits;
    }
  });
}

// ---------------------------------------------------------------------------
// Ficha (película / serie) y episodios
// ---------------------------------------------------------------------------

function parseFacts(html) {
  const s = String(html || '');
  const meta = (name) => decodeHtml((new RegExp(`<meta\\b[^>]*(?:name|property)\\s*=\\s*["']${name}["'][^>]*content\\s*=\\s*["']([^"']*)["']`, 'i').exec(s)
    || new RegExp(`<meta\\b[^>]*content\\s*=\\s*["']([^"']*)["'][^>]*(?:name|property)\\s*=\\s*["']${name}["']`, 'i').exec(s)
    || [])[1] || '');
  const h1 = stripTags((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(s) || [])[1] || '');
  const titleTag = stripTags((/<title>([\s\S]*?)<\/title>/i.exec(s) || [])[1] || '');
  let title = h1 || meta('og:title') || titleTag.split('|')[0].trim();
  title = title
    .replace(/^ver\s+/i, '')
    .replace(/\s+online\s+gratis.*$/i, '')
    .replace(/\s+en\s+espa[ñn]ol\s+latino.*$/i, '')
    .replace(/\s*\(\d{4}\)\s*$/, '')
    .trim();
  const description = meta('og:description') || meta('description') || '';
  const poster = meta('og:image') || firstImage((/<h1\b[\s\S]{0,600}?<\/h1>/i.exec(s) || [])[0] || '') || firstImage(s);
  const yearMatch = /\b((?:19|20)\d{2})\b/.exec(`${meta('og:title')} ${meta('description')} ${titleTag}`);
  const genres = [...s.matchAll(/<a\b[^>]*href\s*=\s*["'][^"']*\/genero\/[^"']*["'][^>]*>([\s\S]{0,80}?)<\/a>/gi)]
    .map((mm) => stripTags(mm[1]))
    .filter(Boolean);
  return {
    title,
    description,
    poster: poster ? absoluteUrl(poster, base()) : undefined,
    year: yearMatch ? Number(yearMatch[1]) : null,
    genres: [...new Set(genres)].slice(0, 6),
  };
}

/** Temporadas enlazadas en la ficha (?ep_season=N). */
function parseSeasons(html) {
  const out = new Set();
  const s = String(html || '');
  for (const m of s.matchAll(/[?&]ep_season=(\d{1,2})\b/gi)) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 0 && n <= 60) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Episodios de una ficha: enlace `/episodio/<slug>/` + su "numerando" (1×3).
 * Dooplay lo pinta al lado del título, pero el tema puede cambiarlo, así que
 * se busca el numerando más cercano al enlace (antes o después).
 */
function parseEpisodes(html, siteBase = base()) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const anchorRe = /<a\b([^>]*)>([\s\S]{0,400}?)<\/a>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = anchorRe.exec(src)) !== null) {
    const href = (/\bhref\s*=\s*"([^"]*)"/i.exec(m[1]) || /\bhref\s*=\s*'([^']*)'/i.exec(m[1]) || [])[1];
    if (!href || !/\/episodio\//i.test(href)) continue;
    const abs = absoluteUrl(href, siteBase);
    if (!abs) continue;
    let path = '';
    try { path = new URL(abs).pathname; } catch (_) { continue; }
    const slug = (/\/episodio\/([^/?#]+)/i.exec(path) || [])[1];
    if (!slug || seen.has(slug)) continue;

    // La búsqueda del "numerando" se limita a la propia tarjeta: hacia atrás
    // hasta el comienzo del bloque y hacia delante hasta su cierre.
    const beforeRaw = src.slice(Math.max(0, m.index - 200), m.index);
    const startCut = Math.max(
      beforeRaw.lastIndexOf('<article'),
      beforeRaw.lastIndexOf('<li'),
      beforeRaw.lastIndexOf('<div'),
    );
    const before = startCut > 0 ? beforeRaw.slice(startCut) : beforeRaw;
    const tail = src.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const endCut = tail.search(/<\/article>|<\/li>|<\/div>/i);
    const after = endCut >= 0 ? tail.slice(0, endCut) : tail.slice(0, 220);
    const own = numerandoOf(`${m[2]}`);
    const prev = numerandoOf(before);
    const next = numerandoOf(after);
    const found = own || next || prev;
    const title = stripTags(m[2]) || slug.replace(/-/g, ' ');
    seen.add(slug);
    out.push({
      slug,
      title,
      season: found ? found.season : null,
      episode: found ? found.episode : null,
      // Distancia al enlace: sirve para descartar el numerando del vecino.
      distance: found === own ? 0 : (found === next ? 1 : 2),
    });
    if (out.length >= 400) break;
  }
  return out;
}

/** Se queda con los episodios que traen numerando propio creíble. */
function cleanEpisodes(list) {
  const rows = (Array.isArray(list) ? list : []).filter((e) => e && e.slug
    && e.season != null && e.episode != null
    && Number.isFinite(Number(e.season)) && Number.isFinite(Number(e.episode)));
  // Un numerando "prestado" del vecino siempre choca con otro episodio.
  const byNumber = new Map();
  for (const e of rows) {
    const key = `${e.season}x${e.episode}`;
    const prev = byNumber.get(key);
    if (!prev || (e.distance || 0) < (prev.distance || 0)) byNumber.set(key, e);
  }
  return [...byNumber.values()]
    .map((e) => ({ ...e, season: Number(e.season), episode: Number(e.episode) }))
    .sort((a, b) => (a.season - b.season) || (a.episode - b.episode));
}

async function fetchSeriesPage(slug, search = '') {
  const url = `${pageUrlFor({ kind: 'series', slug })}${search}`;
  const referer = search ? `${base()}/serie/${slug}/` : `${base()}/`;
  return fetchPage(url, { referer, timeoutMs: 10000 });
}

async function getMeta(ref) {
  const { kind, slug } = normalizeRef(ref);
  return metaCache.getOrSet(`dtp:meta:${kind}:${slug}`, async () => {
    if (kind === 'movie') {
      // Para una película no hace falta la ficha: el reproductor está en la
      // propia página y el pipeline solo necesita "un vídeo".
      return {
        id: `dtp:pelicula:${slug}`,
        type: 'movie',
        name: slug.replace(/-/g, ' '),
        videos: [{ season: 1, episode: 0, title: 'Película' }],
      };
    }

    const page = await fetchSeriesPage(slug);
    const facts = parseFacts(page.body);
    let episodes = cleanEpisodes(parseEpisodes(page.body, base()));
    // Fichas que solo pintan la temporada activa: se piden las demás.
    if (!episodes.length) {
      for (const season of parseSeasons(page.body).slice(0, 3)) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const p = await fetchSeriesPage(slug, `?ep_season=${season}`);
          episodes = cleanEpisodes(parseEpisodes(p.body, base()));
          if (episodes.length) break;
        } catch (_) {}
      }
    }
    for (const e of episodes) {
      epUrlCache.set(`dtp:ep:${slug}:${e.season}:${e.episode}`, episodeUrlFor(e.slug));
    }
    if (!episodes.length) {
      throw new Error(`La ficha no lista episodios (${slug})`);
    }

    return {
      id: `dtp:serie:${slug}`,
      type: 'series',
      name: facts.title || slug.replace(/-/g, ' '),
      poster: facts.poster,
      posterShape: 'poster',
      background: facts.poster,
      description: `${SOURCE}\n\n${facts.description || 'Sin sinopsis.'}`.slice(0, 900),
      genres: facts.genres,
      releaseInfo: facts.year ? String(facts.year) : '',
      seasons: parseSeasons(page.body),
      videos: episodes.map((e) => ({
        id: `dtp:serie:${slug}:${e.season}:${e.episode}`,
        title: e.title || `Episodio ${e.episode}`,
        season: e.season,
        episode: e.episode,
        episodeSlug: e.slug,
        released: facts.year ? `${facts.year}-01-01` : undefined,
      })),
    };
  });
}

/** URL del `/episodio/<slug>/` que corresponde a (temporada, episodio). */
async function episodeUrl(slug, season, episode) {
  const cacheKey = `dtp:ep:${slug}:${season}:${episode}`;
  const hit = epUrlCache.get(cacheKey);
  if (hit) return hit;
  const meta = await getMeta(makeRef('series', slug));
  const video = (meta.videos || []).find((v) => Number(v.season) === Number(season)
    && Number(v.episode) === Number(episode));
  if (!video) return null;
  const url = video.episodeSlug ? episodeUrlFor(video.episodeSlug) : null;
  if (url) epUrlCache.set(cacheKey, url);
  return url;
}

// ---------------------------------------------------------------------------
// Reproductores (opciones Dooplay)
// ---------------------------------------------------------------------------

/** Atributo de una etiqueta, con comillas simples o dobles. */
function attr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i');
  const reS = new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i');
  return decodeHtml(((re.exec(tag) || reS.exec(tag) || [])[1] || '')).trim();
}

const SERVER_LABEL_RE = /<span[^>]*class=["'][^"']*\bserver\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i;
const TITLE_LABEL_RE = /<span[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i;
const FLAG_RE = /(?:flags\/|img\/)([a-z]{2,3})\.png/i;

/**
 * Opciones del reproductor de la página del episodio/película.
 * Devuelve [{ post, nume, type, server, lang, label }].
 */
function parsePlayerOptions(html) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const push = (tag, inner) => {
    const post = attr(tag, 'data-post');
    const nume = attr(tag, 'data-nume');
    const type = attr(tag, 'data-type');
    if (!post || !nume || !type) return;
    if (!/^\d+$/.test(post)) return;
    if (/trailer/i.test(tag) || /trailer/i.test(nume)) return;
    const key = `${post}/${type}/${nume}`;
    if (seen.has(key)) return;
    seen.add(key);

    const body = String(inner || '');
    const serverRaw = stripTags((SERVER_LABEL_RE.exec(body) || [])[1] || '');
    const titleRaw = stripTags((TITLE_LABEL_RE.exec(body) || [])[1] || '');
    const flag = (FLAG_RE.exec(body) || [])[1] || '';
    const label = [titleRaw, serverRaw, flag].filter(Boolean).join(' ');
    const lang = langOfLabel(label);
    // "Opción 1" no dice nada: se prefiere el nombre del host si existe.
    const server = serverRaw && !/^opci[óo]n\s*\d+$/i.test(serverRaw)
      ? serverRaw
      : (prettyServer(serverRaw || titleRaw) || titleRaw || `Servidor ${nume}`);
    out.push({ post, nume, type, server, lang, label: stripTags(body).slice(0, 80) });
  };

  // 1) Opciones estándar de Dooplay
  const liRe = /<li\b([^>]*\bdooplay_player_option\b[^>]*)>([\s\S]{0,900}?)<\/li>/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = liRe.exec(src)) !== null) push(m[1], m[2]);

  // 2) Cualquier etiqueta con los tres data-*
  if (!out.length) {
    const tagRe = /<[a-z][^>]*\bdata-post\s*=\s*["'][^"']+["'][^>]*>/gi;
    let t;
    // eslint-disable-next-line no-cond-assign
    while ((t = tagRe.exec(src)) !== null) {
      const tag = t[0];
      if (!/\bdata-nume\s*=/i.test(tag) || !/\bdata-type\s*=/i.test(tag)) continue;
      const end = src.indexOf('</li>', t.index);
      const inner = src.slice(t.index + tag.length, end > 0 ? Math.min(end, t.index + 900) : t.index + 400);
      push(tag, inner);
    }
  }
  return out;
}

/** Normaliza lo que devuelve el tema: URL suelta o `<iframe src="…">`. */
function embedUrlFrom(value) {
  let v = String(value || '').trim();
  if (!v) return '';
  if (/^</.test(v)) {
    const src = (/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(v) || [])[1]
      || (/\bsrc\s*=\s*["']([^"']+)["']/i.exec(v) || [])[1];
    v = src ? decodeHtml(src) : '';
  }
  v = decodeHtml(v).replace(/\\\//g, '/').trim();
  if (v.startsWith('//')) v = `https:${v}`;
  if (!/^https?:\/\//i.test(v)) return '';
  if (/(youtube\.com|youtu\.be|googletagmanager|google-analytics)/i.test(v)) return '';
  return v;
}

function embedFromJson(json) {
  if (!json || typeof json !== 'object') return '';
  const direct = embedUrlFrom(json.embed_url || json.embedUrl || json.url || json.src);
  if (direct) return direct;
  if (typeof json.html === 'string') return embedUrlFrom(json.html);
  if (json.data && typeof json.data === 'object') return embedFromJson(json.data);
  return '';
}

/**
 * Embed de una opción concreta.
 * 1º la ruta REST del tema (GET, barata), 2º `admin-ajax` (POST clásico).
 */
async function openPlayerOption(opt, pageUrl) {
  const b = base();
  const referer = pageUrl || `${b}/`;
  const restUrl = `${b}/wp-json/dooplayer/v2/${encodeURIComponent(opt.post)}/${encodeURIComponent(opt.type)}/${encodeURIComponent(opt.nume)}`;
  try {
    const p = await fetchPage(restUrl, { referer, timeoutMs: 10000, headers: { Accept: 'application/json, */*' } });
    if (p.body) {
      let json = null;
      try { json = JSON.parse(p.body); } catch (_) {}
      const url = embedFromJson(json) || embedUrlFrom(p.body);
      if (url) return { url, via: 'rest' };
    }
  } catch (e) {
    log(SOURCE, `REST dooplayer ${opt.post}/${opt.type}/${opt.nume}:`, e.message);
  }
  try {
    const r = await postForm(`${b}/wp-admin/admin-ajax.php`, {
      action: 'doo_player_ajax',
      post: opt.post,
      nume: opt.nume,
      type: opt.type,
    }, { referer, timeoutMs: 12000, headers: extraHeaders() });
    const json = r.json || (() => { try { return JSON.parse(r.text); } catch (_) { return null; } })();
    const url = embedFromJson(json) || embedUrlFrom(r.text);
    if (url) return { url, via: 'ajax' };
  } catch (e) {
    log(SOURCE, `admin-ajax ${opt.post}/${opt.type}/${opt.nume}:`, e.message);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------

function isChallengeError(e) {
  if (!e) return false;
  if (e.blocked) return true; // el host ya está aparcado por un 403/429
  if (e.status === 403 || e.status === 429 || e.status === 503) return true;
  return /cloudflare|just a moment|challenge|captcha/i.test(`${e.message || ''} ${e.snippet || ''}`);
}

function challengeReason(e) {
  const base_ = 'Cloudflare bloquea las peticiones de esta IP (managed challenge)';
  const extra = 'DeTodoPelículas solo responde bien desde IP residencial o con un reader/proxy que resuelva el reto (READERS / PROXY_TEMPLATE).';
  const detail = e && e.message ? ` · ${e.message}` : '';
  return `${base_}. ${extra}${detail}`;
}

/**
 * ¿Cómo monta el tema el reproductor?
 *
 *   'dooplay' -> sirve las opciones en el HTML (lo que sabe leer este módulo)
 *   'js'      -> un componente propio pinta los servidores y pide el iframe a
 *                la API del sitio (`dtp/app/v1/sources/<id>`, firmada con HMAC);
 *                el HTML no trae ni un embed, así que no hay nada que rascar
 *   'unknown' -> no se reconoce ninguna de las dos cosas
 */
function detectPlayerMode(html) {
  const s = String(html || '');
  if (/dooplay_player_option|data-post\s*=\s*["']\d+["'][^>]*data-nume/i.test(s)) return 'dooplay';
  if (/cargando v[ií]deo|servidor\s*1|inicia sesi[oó]n con telegram|dtp\/app\/v1|player-tokens/i.test(s)) return 'js';
  if (/<iframe\b[^>]*\bsrc=/i.test(s)) return 'dooplay';
  return 'unknown';
}

/** id del post en WordPress (películas/series/episodios) a partir del slug. */
async function postIdFor({ kind, slug, episodeSlug }) {
  const b = base();
  const map = { movie: 'movies', series: 'tvshows', episode: 'episodes' };
  const cpt = map[kind] || 'movies';
  const target = kind === 'episode' ? episodeSlug : slug;
  if (!target) return null;
  const url = `${b}/?rest_route=/wp/v2/${cpt}&slug=${encodeURIComponent(target)}&_fields=id,slug&per_page=2`;
  const p = await fetchPage(url, {
    referer: `${b}/`, timeoutMs: 8000, headers: { Accept: 'application/json, */*' },
  });
  let list = [];
  try { list = JSON.parse(p.body); } catch (_) { return null; }
  if (!Array.isArray(list) || !list.length) return null;
  const hit = list.find((x) => x && x.slug === target) || list[0];
  return hit && hit.id ? String(hit.id) : null;
}

/**
 * Plan B cuando la página no trae opciones: se pregunta al reproductor del
 * tema por el id del post (`dooplayer/v2`) y, si no, por `admin-ajax`.
 * Se prueban pocos tipos/índices: si el tema cambió el nombre del tipo, el
 * diagnóstico dirá exactamente qué se intentó.
 */
async function restFallback({ kind, slug, episodeSlug, pageUrl }) {
  const tried = [];
  let postId = null;
  try {
    postId = await postIdFor({ kind, slug, episodeSlug });
  } catch (e) {
    tried.push({ step: 'post-id', error: e.message });
  }
  if (!postId) return { url: '', tried };

  const types = kind === 'movie' ? ['movie', 'movies'] : ['episode', 'episodes', 'tv'];
  const numes = ['1', '2'];
  for (const type of types) {
    for (const nume of numes) {
      const opt = { post: postId, nume, type };
      // eslint-disable-next-line no-await-in-loop
      const r = await openPlayerOption(opt, pageUrl);
      tried.push({ post: postId, type, nume, ok: !!(r && r.url), via: (r && r.via) || null });
      if (r && r.url) return { url: r.url, tried, opt };
    }
  }
  return { url: '', tried, postId };
}

/**
 * Página -> opciones -> embeds -> .m3u8
 */
async function streamsFromPage(page, opts = {}) {
  const {
    slug, season = null, episode = null, movie = false, probe = false,
  } = opts;
  const html = page.body || '';
  const pageUrl = page.url || '';
  const requestedUrl = opts.requestedUrl || pageUrl;
  const diag = {
    page: pageUrl,
    pageChars: html.length,
    options: [],
    embeds: 0,
    hls: 0,
    reason: null,
  };
  // El episodio puede acabar redirigido a la ficha de la serie (el sitio lo
  // hace cuando el player de esa build es JavaScript). Se anota siempre y, si
  // la redirección cae en OTRA temporada, no se devuelve nada: sería el
  // episodio equivocado.
  if (requestedUrl && pageUrl && requestedUrl !== pageUrl) {
    diag.redirectedFrom = requestedUrl;
    const wantedSeason = Number(season);
    const redirectedSeason = Number((/[?&]ep_season=(\d{1,2})/.exec(pageUrl) || [])[1]);
    if (!movie && Number.isFinite(wantedSeason) && Number.isFinite(redirectedSeason)
      && redirectedSeason !== wantedSeason) {
      diag.reason = `la web redirige el episodio a la temporada ${redirectedSeason} (se pedía la ${wantedSeason})`;
      log(SOURCE, `${slug} T${season}E${episode}: ${diag.reason}`);
      return tagDiag([], diag);
    }
    if (!movie) diag.unverifiedEpisode = true;
  }

  const options = parsePlayerOptions(html);
  diag.player = detectPlayerMode(html);
  diag.options = options.map((o) => ({ server: o.server, type: o.type, nume: o.nume, lang: o.lang })).slice(0, 12);

  // Embeds: primero las opciones del tema, luego lo que haya suelto en el HTML
  // (iframes, data-*, enlaces a reproductores conocidos).
  const extra = extractEmbeds(html, pageUrl);
  const embeds = [];
  const seen = new Set();
  const addEmbed = (url, server, referer, lang) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    embeds.push({ url, server: server || prettyServer(hostOf(url)), referer: referer || pageUrl, lang: lang || '' });
  };

  const opened = await pMap(options.slice(0, 8), async (opt) => {
    const r = await openPlayerOption(opt, requestedUrl);
    return r ? { ...r, opt } : null;
  }, 3);
  for (const o of opened.filter(Boolean)) addEmbed(o.url, o.opt.server, requestedUrl, o.opt.lang);
  for (const e of extra.slice(0, 6)) addEmbed(e.url, '', pageUrl, '');

  // Sin opciones en el HTML (build nueva con player en JavaScript): se prueba
  // el reproductor del tema por id de post. Es lo último antes de rendirse.
  if (!embeds.length) {
    try {
      const fb = await restFallback({
        kind: movie ? 'movie' : 'episode', slug, episodeSlug: opts.episodeSlug, pageUrl: requestedUrl,
      });
      diag.rest = fb.tried;
      if (fb.url) addEmbed(fb.url, '', requestedUrl, '');
    } catch (e) {
      diag.rest = [{ error: e.message }];
    }
  }
  diag.embeds = embeds.length;

  const audio = (opts.lang || langOfLabel(embeds.map((e) => e.lang).join(' ')) || 'Latino');
  const found = [];

  // Atajo: si la página ya trae un .m3u8, se entrega sin resolver nada más.
  for (const direct of collectM3u8(html, pageUrl).slice(0, 3)) {
    found.push({
      url: direct,
      quality: qualityFromUrl(direct),
      server: prettyServer(hostOf(direct)),
      headers: { 'User-Agent': DESKTOP_UA, Referer: pageUrl },
      audio,
      source: SOURCE,
      slug,
      ...(movie ? { episode: 0 } : { season, episode }),
    });
  }

  if (embeds.length) {
    const resolved = await resolveEmbedList(
      embeds.map((e) => ({ url: e.url, server: e.server, referer: e.referer })),
      { referer: pageUrl, concurrency: 3, budgetMs: 22000, probe }
    );
    diag.resolve = resolved && resolved.diag ? resolved.diag : null;
    for (const r of resolved) {
      if (!isHlsUrl(r.url)) continue;
      found.push({
        ...r,
        audio: audio || r.audio,
        source: SOURCE,
        slug,
        ...(movie ? { episode: 0 } : { season, episode }),
      });
    }
  }

  const unique = [];
  const urls = new Set();
  for (const s of found) {
    if (!s || !isHlsUrl(s.url) || urls.has(s.url)) continue;
    urls.add(s.url);
    unique.push(s);
  }
  diag.hls = unique.length;
  if (!unique.length) {
    if (!options.length && !extra.length && !embeds.length) {
      diag.reason = diag.player === 'js'
        ? 'el reproductor se monta con JavaScript (API firmada del sitio): el HTML no trae ningún embed'
        : 'la página no trae opciones de reproductor ni embeds';
    } else {
      diag.reason = 'los embeds no devolvieron .m3u8';
    }
    log(SOURCE, `${slug} ${movie ? '' : `T${season}E${episode}`}: sin HLS (${diag.reason})`);
  }
  return tagDiag(unique, diag);
}

/**
 * Streams de una ficha.
 * @param {string} ref   `serie/slug` | `pelicula/slug` | slug
 * @param {object} want  { movie, season, episode }
 */
async function getStreams(ref, want = {}, opts = {}) {
  const { kind, slug } = normalizeRef(ref, want.movie ? 'movie' : 'series');
  const movie = want.movie === true || kind === 'movie';
  const season = movie ? null : (Number(want.season) || 1);
  const episode = movie ? 0 : (Number(want.episode) || 1);

  let requestedUrl;
  let referer;
  if (movie) {
    requestedUrl = pageUrlFor({ kind: 'movie', slug });
    referer = `${base()}/`;
  } else {
    requestedUrl = await episodeUrl(slug, season, episode);
    referer = pageUrlFor({ kind: 'series', slug });
    if (!requestedUrl) throw new Error(`La ficha no tiene T${season}E${episode}`);
  }

  if (breakerOpen()) throw breakerError();
  let page;
  try {
    page = await fetchPage(requestedUrl, { referer, timeoutMs: 12000 });
  } catch (e) {
    if (isChallengeError(e)) {
      const reason = challengeReason(e);
      tripBreaker(reason);
      const err = new Error(reason);
      err.challenge = true;
      err.status = e.status;
      throw err;
    }
    throw e;
  }

  // El sitio puede devolver la ficha en vez del episodio (redirect): sin
  // opciones de player no hay nada que hacer, pero se deja constancia.
  const episodeSlug = (!movie && requestedUrl) ? (/\/episodio\/([^/?#]+)/i.exec(requestedUrl) || [])[1] : null;
  return streamsFromPage(page, {
    slug,
    episodeSlug,
    season,
    episode,
    movie,
    probe: !!opts.probe,
    requestedUrl,
    lang: opts.lang,
  });
}

module.exports = {
  SITE,
  SOURCE,
  base,
  makeRef,
  normalizeRef,
  parseContentHref,
  parseSearchResults,
  parseEpisodes,
  cleanEpisodes,
  parseSeasons,
  parseFacts,
  parsePlayerOptions,
  numerandoOf,
  langOfLabel,
  embedUrlFrom,
  embedFromJson,
  detectPlayerMode,
  postIdFor,
  restFallback,
  openPlayerOption,
  isChallengeError,
  challengeReason,
  breakerOpen,
  tripBreaker,
  resetBreaker,
  searchShows,
  getMeta,
  episodeUrl,
  streamsFromPage,
  getStreams,
  // expuesto para tests
  _caches: { searchCache, metaCache, epUrlCache },
};
