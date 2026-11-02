'use strict';

/**
 * Resolvedor de IMDb.
 *
 * El addon ya NO entrega catálogo: Stremio lo llama cuando el usuario abre
 * cualquier ficha y le pasa un ID de IMDb (`tt1234567` o `tt1234567:1:3`).
 * Aquí traducimos ese ID a títulos buscables en las webs de doramas:
 *
 *   1. Cinemeta (Stremio)  -> título internacional, año, TMDB id y episodios
 *   2. IMDb suggestion     -> título + año (rápido, sin scraping)
 *   3. Página de IMDb      -> og:title / JSON-LD / alternateName
 *   4. TMDB (es-MX)        -> título en español, que es como lo indexan
 *                             DoramasYT y DoramasFlix
 *
 * Todo es "best effort": si una fuente falla se usan las demás.
 */

const { getPage } = require('./http');
const { Cache } = require('./cache');
const { withTimeout, decodeHtml, stripTags, normText, log } = require('./util');

const CINEMETA = 'https://v3-cinemeta.strem.io';
const SUGGEST = 'https://v3.sg.media-imdb.com/suggestion/x';
const IMDB = 'https://www.imdb.com';
const TMDB = 'https://www.themoviedb.org';

const infoCache = new Cache(2 * 60 * 60 * 1000, 500); // 2 h

// Países hispanohablantes: sus títulos alternativos son los que usan las webs.
const ES_COUNTRIES = new Set([
  'ES', 'MX', 'AR', 'CL', 'CO', 'PE', 'VE', 'UY', 'EC', 'BO', 'PY', 'CR',
  'DO', 'GT', 'HN', 'NI', 'PA', 'SV', 'CU', 'PR', 'US',
]);
const ES_PLACES = /spain|españa|mexico|méxico|latin|latin america|latinoam|argentina|chile|colombia|peru|perú|venezuela|uruguay|ecuador|bolivia|paraguay|guatemala|honduras|nicaragua|panama|panamá|salvador|cuba|puerto rico|dominican/i;

const ID_RE = /^(tt\d{5,10})(?::(\d{1,4}):(\d{1,5}))?$/i;

/**
 * `tt1234567` (película) o `tt1234567:2:5` (serie).
 * Devuelve null si no es un ID de IMDb.
 */
function parseImdbId(id) {
  const m = ID_RE.exec(String(id || '').trim());
  if (!m) return null;
  const season = m[2] != null ? Number(m[2]) : null;
  const episode = m[3] != null ? Number(m[3]) : null;
  return {
    imdbId: m[1].toLowerCase(),
    season: Number.isFinite(season) ? season : null,
    episode: Number.isFinite(episode) ? episode : null,
    isEpisode: season != null && episode != null,
  };
}

function yearOf(value) {
  const m = /\b((?:18|19|20)\d{2})\b/.exec(String(value || ''));
  return m ? Number(m[1]) : null;
}

/** Limpia un título: entidades, sufijos de idioma, temporadas, año final. */
function cleanName(value) {
  let s = stripTags(decodeHtml(String(value == null ? '' : value)));
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/\s*[-–—|]\s*The Movie Database.*$/i, '').trim();
  s = s.replace(/\s*\(\s*(?:TMDB|IMDb)\s*\)\s*$/i, '').trim();
  s = s.replace(/\s*[-–|]\s*(?:The Movie Database|TMDB|IMDb)\s*$/i, '').trim();
  s = s.replace(/\s*\((?:TV Series|TV Mini Series|TV Movie|Movie|Video|Short|Serie de TV|Película)\b[^)]*\)\s*$/i, '').trim();
  s = s.replace(/\s*\(\s*(?:18|19|20)\d{2}(?:\s*[–-]\s*(?:18|19|20)?\d{2,4})?\s*\)\s*$/, '').trim();
  s = s.replace(/\s*[-–]\s*(?:Sub\s*Español|Latino|Castellano|Español)\s*$/i, '').trim();
  return s;
}

async function getJson(url, opts = {}) {
  const page = await getPage(url, {
    timeoutMs: 6000,
    ...opts,
    headers: { Accept: 'application/json, text/plain, */*', ...(opts.headers || {}) },
  });
  try {
    return JSON.parse(page.body);
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Parsers (puros, testeables sin red)
// ---------------------------------------------------------------------------

/** Respuesta de v3-cinemeta.strem.io/meta/<tipo>/<id>.json */
function parseCinemeta(json, fallbackType = 'series') {
  const meta = json && json.meta;
  if (!meta || !meta.name) return null;
  const tmdbId = String(
    meta.moviedb_id != null ? meta.moviedb_id
      : (meta.tmdb_id != null ? meta.tmdb_id
        : (meta.tmdbId != null ? meta.tmdbId : ''))
  ).replace(/\D/g, '');

  const videos = (Array.isArray(meta.videos) ? meta.videos : []).map((v) => {
    const season = Number(v.season != null ? v.season : 1);
    const raw = v.episode != null ? v.episode : (v.number != null ? v.number : v.ep);
    const episode = Number(raw);
    return {
      season: Number.isFinite(season) ? season : 1,
      episode: Number.isFinite(episode) ? episode : null,
      name: cleanName(v.name || v.title || ''),
      released: v.released || v.releaseDate || '',
    };
  }).filter((v) => v.episode != null);

  const year = yearOf(meta.releaseInfo) || yearOf(meta.year) || yearOf(meta.released);
  const genres = Array.isArray(meta.genres) ? meta.genres.filter(Boolean) : [];

  return {
    name: cleanName(meta.name) || meta.name,
    year,
    type: meta.type || fallbackType,
    tmdbId,
    videos,
    genres,
    description: stripTags(meta.description || ''),
  };
}

/**
 * Respuesta de v3.sg.media-imdb.com/suggestion/x/<id>.json.
 * OJO: si se consulta por un tt-id, la API puede devolver coincidencias
 * aproximadas de OTRO título; solo vale si el id coincide exactamente.
 */
function parseSuggestion(json, imdbId = '') {
  const list = (json && Array.isArray(json.d)) ? json.d : [];
  if (!list.length) return null;
  const want = String(imdbId || '').toLowerCase();
  let hit = list[0];
  if (want) {
    hit = list.find((x) => String((x && x.id) || '').toLowerCase() === want);
    if (!hit) return null;
  }
  if (!hit || !hit.l) return null;
  const q = String(hit.q || hit.qid || '');
  return {
    name: cleanName(hit.l),
    year: yearOf(hit.y) || yearOf(hit.s),
    type: /series|tv|show/i.test(q) ? 'series' : 'movie',
    rank: Number(hit.rank) || 0,
  };
}

/** Página de IMDb (/title/tt…/): <title>, og:title y JSON-LD. */
function parseImdbHtml(html) {
  const s = String(html || '');
  const out = { name: '', year: null, aliases: [] };
  const rawTitle = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s) || [])[1] || '';
  const ogTitle = (/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i.exec(s) || [])[1] || '';
  // "Vincenzo (TV Series 2021–2021)" / "Vincenzo (2021) - IMDb"
  const base = stripTags(decodeHtml(ogTitle || rawTitle))
    .replace(/\s*[-–|]\s*IMDb\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const paren = /^(.+?)\s*\(([^)]*)\)\s*$/.exec(base);
  if (paren) {
    out.name = cleanName(paren[1]);
    out.year = yearOf(paren[2]);
  } else {
    out.name = cleanName(base);
  }
  if (!out.name) out.name = cleanName(rawTitle);

  for (const block of s.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data = null;
    try { data = JSON.parse(block[1]); } catch (_) { continue; }
    const items = Array.isArray(data) ? data : [data];
    for (const it of items) {
      if (!it) continue;
      const alt = it.alternateName;
      if (typeof alt === 'string') out.aliases.push(alt);
      else if (Array.isArray(alt)) out.aliases.push(...alt);
      if (!out.name && it.name) out.name = cleanName(it.name);
      if (!out.year && it.datePublished) out.year = yearOf(it.datePublished);
    }
  }
  out.aliases = [...new Set(out.aliases.map(cleanName).filter(Boolean))];
  return out;
}

/**
 * Tabla de títulos alternativos de TMDB (`/{tv|movie}/{id}/titles`).
 * Filas: <tr><td>Título</td><td>ES</td>…</tr>
 * Devuelve [{ title, country }].
 */
function parseTmdbAltTitles(html) {
  const out = [];
  const seen = new Set();
  const rows = String(html || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const row of rows) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map((c) => stripTags(decodeHtml(c[1])).replace(/\s+/g, ' ').trim());
    if (!cells.length || !cells[0]) continue;
    const title = cleanName(cells[0]);
    if (!title || /^(t[ií]tulo|title|pa[ií]s|country|idioma|language)$/i.test(title)) continue;
    // La 2ª columna es el tipo de título; el país va aparte. Si aparece un
    // código de 2 letras (ES, MX…) lo usamos como pista.
    const meta = cells.slice(1).join(' ');
    const country = (meta.match(/\b([A-Z]{2})\b/) || [])[1] || '';
    const key = `${title.toLowerCase()}|${country}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title, country });
    if (out.length >= 60) break;
  }
  return out;
}

/**
 * "Also known as" de IMDb (/title/<id>/releaseinfo/).
 * Filas: <td class="aka-item__name">Título</td><td class="aka-item__details">(Spain)</td>
 * Devuelve [{ title, place }].
 */
function parseImdbAkas(html) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const push = (title, place) => {
    const key = String(title || '').toLowerCase();
    if (!title || seen.has(key)) return;
    seen.add(key);
    out.push({ title, place: String(place || '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim() });
  };

  // Estructura clásica: tabla con <td class="aka-item__name">…
  for (const row of s.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const block = row[1];
    const name = (/class="[^"]*aka-item__name[^"]*"[^>]*>([\s\S]*?)<\/td>/i.exec(block) || [])[1];
    if (!name) continue;
    const details = (/class="[^"]*aka-item__details[^"]*"[^>]*>([\s\S]*?)<\/td>/i.exec(block) || [])[1] || '';
    push(cleanName(name), stripTags(decodeHtml(details)));
    if (out.length >= 60) return out;
  }
  if (out.length) return out;

  // Estructura nueva: lista <li> país + títulos, solo dentro de la sección AKA
  // (fuera de ella hay más listas de metadatos que no son títulos).
  const akaIdx = s.search(/id=["']akas["']/i);
  const scope = akaIdx >= 0 ? s.slice(akaIdx, akaIdx + 250000) : s;
  for (const item of scope.matchAll(/<li\b[^>]*class="[^"]*ipc-metadata-list__item[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)) {
    const block = item[1];
    const label = (/class="[^"]*ipc-metadata-list-item__label[^"]*"[^>]*>([\s\S]*?)<\//i.exec(block) || [])[1] || '';
    // El <li> exterior puede quedar cortado por un </li> interno: tomamos
    // el texto hasta el siguiente '<'.
    const contents = [...block.matchAll(/class="[^"]*(?:list-content-item|ipc-inline-list__item)[^"]*"[^>]*>([^<]+)/gi)]
      .map((m) => cleanName(m[1]))
      .filter(Boolean);
    for (const title of contents) push(title, stripTags(decodeHtml(label)));
    if (out.length >= 60) break;
  }
  return out;
}

/** Página de TMDB: <title>, og:title y JSON-LD (título localizado/original). */
function parseTmdbTitles(html) {
  const s = String(html || '');
  const out = [];
  const push = (v) => { const n = cleanName(v); if (n) out.push(n); };
  push((/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i.exec(s) || [])[1]);
  push((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s) || [])[1]);
  for (const block of s.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data = null;
    try { data = JSON.parse(block[1]); } catch (_) { continue; }
    const items = Array.isArray(data) ? data : [data];
    for (const it of items) {
      if (!it) continue;
      push(it.name);
      if (typeof it.alternateName === 'string') push(it.alternateName);
      else if (Array.isArray(it.alternateName)) it.alternateName.forEach(push);
    }
  }
  return [...new Set(out.filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Red
// ---------------------------------------------------------------------------

async function fetchCinemeta(imdbId, type) {
  const order = type === 'movie' ? ['movie', 'series'] : ['series', 'movie'];
  for (const t of order) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const json = await getJson(`${CINEMETA}/meta/${t}/${imdbId}.json`);
      const meta = parseCinemeta(json, t);
      if (meta) return meta;
    } catch (e) {
      log('IMDb', `cinemeta ${t} falló:`, e.message);
    }
  }
  return null;
}

async function fetchSuggestion(imdbId) {
  try {
    const json = await getJson(`${SUGGEST}/${imdbId}.json?includeVideos=0`);
    return parseSuggestion(json, imdbId);
  } catch (e) {
    log('IMDb', 'suggestion falló:', e.message);
    return null;
  }
}

async function fetchImdbPage(imdbId) {
  try {
    const page = await getPage(`${IMDB}/title/${imdbId}/`, {
      timeoutMs: 6000,
      headers: { 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.6' },
    });
    return parseImdbHtml(page.body);
  } catch (e) {
    log('IMDb', 'página IMDb falló:', e.message);
    return null;
  }
}

async function fetchTmdbTitles(tmdbId, type) {
  if (!tmdbId) return [];
  const kind = type === 'movie' ? 'movie' : 'tv';
  try {
    const page = await getPage(`${TMDB}/${kind}/${tmdbId}?language=es-MX`, {
      timeoutMs: 6000,
      headers: { 'Accept-Language': 'es-MX,es;q=0.9,en;q=0.5' },
    });
    return parseTmdbTitles(page.body);
  } catch (e) {
    log('IMDb', 'TMDB falló:', e.message);
    return [];
  }
}

/** Tabla de títulos alternativos de TMDB ({tv|movie}/{id}/titles). */
async function fetchTmdbAltTitles(tmdbId, type) {
  if (!tmdbId) return [];
  const kind = type === 'movie' ? 'movie' : 'tv';
  try {
    const page = await getPage(`${TMDB}/${kind}/${tmdbId}/titles?language=es-MX`, {
      timeoutMs: 6000,
      headers: { 'Accept-Language': 'es-MX,es;q=0.9,en;q=0.5' },
    });
    return parseTmdbAltTitles(page.body);
  } catch (e) {
    log('IMDb', 'TMDB títulos falló:', e.message);
    return [];
  }
}

/** "Also known as" de IMDb. */
async function fetchImdbAkas(imdbId) {
  try {
    const page = await getPage(`${IMDB}/title/${imdbId}/releaseinfo/`, {
      timeoutMs: 6000,
      headers: { 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.6' },
    });
    return parseImdbAkas(page.body);
  } catch (e) {
    log('IMDb', 'AKAs falló:', e.message);
    return [];
  }
}

/** Extrae el primer id de TMDB de una página de resultados de búsqueda. */
function parseTmdbSearchId(html, kind = 'tv') {
  const m = new RegExp('/' + kind + '/([0-9]{2,8})(?=[-"/?])').exec(String(html || ''));
  return m ? m[1] : '';
}

/** Busca el id de TMDB en la web (fallback si Cinemeta no lo trae). */
async function findTmdbId(name, type) {
  if (!name) return '';
  const kind = type === 'movie' ? 'movie' : 'tv';
  try {
    const page = await getPage(
      `${TMDB}/search/${kind}?query=${encodeURIComponent(name)}&language=es-MX`,
      { timeoutMs: 5000, headers: { 'Accept-Language': 'es-MX,es;q=0.9,en;q=0.5' } }
    );
    return parseTmdbSearchId(page.body, kind);
  } catch (e) {
    log('IMDb', 'búsqueda TMDB falló:', e.message);
    return '';
  }
}

/**
 * Títulos alternativos, priorizando los de España/Latinoamérica, que son los
 * que usan DoramasYT y DoramasFlix.
 * Devuelve { names, tmdbId }.
 */
async function fetchAliases({ imdbId, tmdbId, name, type }) {
  let resolvedTmdbId = tmdbId || '';
  if (!resolvedTmdbId && name) {
    resolvedTmdbId = await withTimeout(findTmdbId(name, type), 5000, 'tmdb search').catch(() => '');
  }

  const [tmdbMain, tmdbAlt, akas] = await Promise.all([
    withTimeout(fetchTmdbTitles(resolvedTmdbId, type), 6000, 'tmdb').catch(() => []),
    withTimeout(fetchTmdbAltTitles(resolvedTmdbId, type), 6000, 'tmdb titles').catch(() => []),
    withTimeout(fetchImdbAkas(imdbId), 6000, 'imdb akas').catch(() => []),
  ]);

  const names = [];
  const seen = new Set();
  const add = (value) => {
    const n = cleanName(value);
    const k = normText(n);
    if (!n || !k || k.length < 2 || seen.has(k)) return;
    seen.add(k);
    names.push(n);
  };

  (tmdbMain || []).forEach(add);                                   // título localizado
  (tmdbAlt || []).filter((x) => ES_COUNTRIES.has(x.country)).forEach((x) => add(x.title));
  (akas || []).filter((x) => ES_PLACES.test(x.place)).forEach((x) => add(x.title));
  (tmdbAlt || []).forEach((x) => add(x.title));                    // resto de idiomas
  (akas || []).forEach((x) => add(x.title));

  return { names: names.slice(0, 16), tmdbId: resolvedTmdbId };
}

/**
 * Información de un título de IMDb.
 * Devuelve { imdbId, name, aliases, names, year, tmdbId, type, videos, source }.
 */
async function getTitleInfo({ imdbId, type = 'series', fast = false } = {}) {
  const id = String(imdbId || '').toLowerCase();
  const kind = type === 'movie' ? 'movie' : 'series';
  // El título completo en caché siempre gana al modo rápido.
  const full = infoCache.get(`${id}:${kind}`);
  if (full) return full;
  return infoCache.getOrSet(`${id}:${kind}${fast ? ':fast' : ''}`, async () => {
    const lookups = [
      withTimeout(fetchCinemeta(id, kind), 6000, 'cinemeta'),
      withTimeout(fetchSuggestion(id), 5000, 'suggestion'),
    ];
    const [cineRes, sugRes] = fast
      ? await Promise.any(lookups.map((p, index) => p.then((value) => {
        if (!value || !value.name) throw new Error('sin título');
        return [0, 1].map((i) => i === index
          ? { status: 'fulfilled', value } : { status: 'fulfilled', value: null });
      }))).catch(() => Promise.allSettled(lookups))
      : await Promise.allSettled(lookups);
    let cine = cineRes.status === 'fulfilled' ? cineRes.value : null;
    let sug = sugRes.status === 'fulfilled' ? sugRes.value : null;
    let imdbPage = null;

    // Plan B: si Cinemeta y suggestion fallan, se lee la ficha de IMDb.
    if (!cine && !sug) {
      imdbPage = await withTimeout(fetchImdbPage(id), 6000, 'imdb page').catch(() => null);
    }
    if (!cine && !sug && (!imdbPage || !imdbPage.name)) {
      const detail = [
        cineRes.status === 'rejected' ? `cinemeta: ${cineRes.reason && cineRes.reason.message}` : '',
        sugRes.status === 'rejected' ? `suggestion: ${sugRes.reason && sugRes.reason.message}` : '',
      ].filter(Boolean).join(' | ');
      throw new Error(`título no encontrado en Cinemeta/IMDb${detail ? ` (${detail})` : ''}`);
    }

    const baseName = (cine && cine.name) || (sug && sug.name) || (imdbPage && imdbPage.name) || '';
    const tmdbHint = (cine && cine.tmdbId) || '';
    const aliasData = fast ? { names: [], tmdbId: tmdbHint } : await withTimeout(
      fetchAliases({ imdbId: id, tmdbId: tmdbHint, name: baseName, type: (cine && cine.type) || kind }),
      8000,
      'aliases'
    ).catch(() => ({ names: [], tmdbId: tmdbHint }));

    const names = [];
    const seen = new Set();
    const push = (v) => {
      const n = cleanName(v);
      const k = normText(n);
      if (!n || !k || k.length < 2 || seen.has(k)) return;
      seen.add(k);
      names.push(n);
    };
    push(baseName);
    push(sug && sug.name);
    (imdbPage && imdbPage.aliases || []).forEach(push);
    (aliasData.names || []).forEach(push);

    const baseKeys = new Set([normText(baseName), normText(sug && sug.name)].filter(Boolean));
    return {
      imdbId: id,
      name: names[0] || '',
      names,
      aliases: (aliasData.names || []).filter((a) => !baseKeys.has(normText(a))),
      year: (cine && cine.year) || (sug && sug.year) || (imdbPage && imdbPage.year) || null,
      tmdbId: (cine && cine.tmdbId) || aliasData.tmdbId || '',
      type: (cine && cine.type) || (sug && sug.type) || kind,
      videos: (cine && cine.videos) || [],
      genres: (cine && cine.genres) || [],
      source: cine ? 'cinemeta' : (sug ? 'imdb-suggestion' : 'imdb-page'),
    };
  });
}

/**
 * Consultas para las webs, en orden de probabilidad.
 * En los sitios de doramas el título suele estar en español, por eso los
 * alias (TMDB) van primero.
 */
function queriesFromInfo(info, max = 5) {
  if (!info) return [];
  const source = [
    ...(info.aliases || []),
    info.name,
    ...(info.names || []),
  ];
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const n = cleanName(v);
    const k = normText(n);
    if (!n || !k || k.length < 2 || seen.has(k)) return;
    if (/^(?:episodio|episode|temporada|season|trailer|teaser)\b/i.test(n)) return;
    seen.add(k);
    out.push(n);
  };
  for (const raw of source) {
    push(raw);
    // Variantes: antes de ":" / " - " y sin paréntesis
    const base = String(raw || '');
    if (base.includes(':')) push(base.split(':')[0]);
    if (/\s[-–]\s/.test(base)) push(base.split(/\s[-–]\s/)[0]);
    if (/\([^)]*\)/.test(base)) push(base.replace(/\([^)]*\)/g, ' '));
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}

/**
 * Nº de episodio absoluto dentro de la serie según los episodios de IMDb.
 * Sirve para sitios que meten todas las temporadas en "Temporada 1".
 */
function absoluteEpisode(info, season, episode) {
  const videos = (info && info.videos) || [];
  const s = Number(season);
  const e = Number(episode);
  if (!Number.isFinite(e)) return null;
  if (!videos.length || !Number.isFinite(s)) return e;
  const per = new Map();
  for (const v of videos) {
    if (!Number.isFinite(Number(v.season)) || !Number.isFinite(Number(v.episode))) continue;
    if (!per.has(Number(v.season))) per.set(Number(v.season), new Set());
    per.get(Number(v.season)).add(Number(v.episode));
  }
  if (s <= 0) return e; // especiales: no hay offset
  let offset = 0;
  // Solo temporadas normales: la 0 son especiales y no cuentan para el absoluto.
  for (const [sn, set] of per) if (sn > 0 && sn < s) offset += set.size;
  return offset + e;
}

/** Nombre del episodio según Cinemeta (para mostrarlo en el stream). */
function episodeName(info, season, episode) {
  const videos = (info && info.videos) || [];
  const hit = videos.find((v) => Number(v.season) === Number(season) && Number(v.episode) === Number(episode));
  return hit ? hit.name : '';
}

module.exports = {
  IMDB,
  CINEMETA,
  TMDB,
  parseImdbId,
  parseCinemeta,
  parseSuggestion,
  parseImdbHtml,
  parseTmdbTitles,
  parseTmdbAltTitles,
  parseImdbAkas,
  cleanName,
  yearOf,
  getTitleInfo,
  queriesFromInfo,
  absoluteEpisode,
  episodeName,
  fetchCinemeta,
  fetchSuggestion,
  fetchImdbPage,
  fetchTmdbTitles,
  fetchTmdbAltTitles,
  fetchImdbAkas,
  findTmdbId,
  parseTmdbSearchId,
  fetchAliases,
};
