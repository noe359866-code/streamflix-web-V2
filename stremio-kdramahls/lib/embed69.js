'use strict';

/**
 * Embed69 (https://embed69.org) — proveedor DIRECTO por ID de IMDb.
 *
 * A diferencia del resto de fuentes, aquí no hay que buscar por título:
 *
 *   película  /video/tt1234567        (o /f/tt1234567)
 *   episodio  /video/tt1234567-1x03   (o /f/tt1234567-1x03)
 *
 * La página puede venir en tres formatos (el sitio los rota sin avisar):
 *
 *  1) `/f/` con puzzle PoW: `POW_CHALLENGE`, `POW_DIFFICULTY`, `POW_SALT` y un
 *     `dataLink` con `sortedEmbeds`. La clave AES es
 *     SHA256(challenge + nonce + salt), donde el nonce se fuerza hasta que
 *     SHA256(challenge + nonce) empiece por `difficulty` ceros. Cada `link`
 *     es base64(IV[16] + ciphertext AES-256-CBC).
 *  2) `/f/` con `link` tipo JWT `a.b.c`: el payload base64url trae `{link}`.
 *  3) `/video/` plano: pestañas `data-lang` + `playServerVast('<url>')`.
 *
 * Los embeds se pasan a `resolveEmbedList`, que se queda solo con HLS.
 * Nunca se evalúa JavaScript del proveedor: el PoW y el AES se hacen con el
 * módulo `crypto` de Node, sin dependencias nuevas.
 */

const crypto = require('node:crypto');
const { getPageFallback } = require('./http');
const { resolveEmbedList } = require('./resolvers');
const { extractEmbeds } = require('./embeds');
const { Cache } = require('./cache');
const {
  absoluteUrl, hostOf, isHlsUrl, qualityFromUrl, prettyServer, log, tagDiag,
} = require('./util');

const SOURCE = 'Embed69';
const KEY = 'e69';
const LANG_LABELS = { LAT: 'Latino', ESP: 'Castellano', SUB: 'Sub Español' };
const LANG_ORDER = ['LAT', 'ESP', 'SUB'];
// Tope de seguridad: un reto imposible no debe comerse el presupuesto del addon.
const MAX_NONCE = 2_000_000;
const MAX_POW_MS = 2500;
const DOWNLOAD_RE = /(download|descarga|direct|\/d\/|\/get\/|mediafire|mega\.nz|gdrive|1fichier|pixeldrain)/i;

const streamCache = new Cache(10 * 60 * 1000, 200);

function base() {
  return String(process.env.EMBED69_BASE || 'https://embed69.org').replace(/\/+$/, '');
}

/** ID que embed69 espera en la ruta. */
function embedSlug(imdbId, want = {}) {
  const id = String(imdbId || '').trim();
  if (!/^tt\d+$/i.test(id)) return '';
  if (want.movie) return id;
  const season = Math.max(1, Number(want.season) || 1);
  const episode = Math.max(1, Number(want.episode) || 1);
  return `${id}-${season}x${String(episode).padStart(2, '0')}`;
}

/** `/video/` redirige a `/f/` cuando el título existe; se prueban los dos. */
function pageUrls(slug) {
  return [`${base()}/video/${slug}`, `${base()}/f/${slug}`];
}

function cleanUrl(raw) {
  const u = String(raw || '').trim()
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/^["']|["']$/g, '')
    .replace(/[),.;]+$/, '');
  return absoluteUrl(u, base() + '/') || u;
}

/** `let dataLink = [...]` / `dataLink = {...};` -> secciones por idioma. */
function parseDataLink(html) {
  const s = String(html || '').replace(/\\\//g, '/');
  const head = /(?:let|var|const)?\s*dataLink\s*=\s*/.exec(s);
  if (!head) return [];
  const start = head.index + head[0].length;
  const open = s[start];
  if (open !== '[' && open !== '{') return [];
  const close = open === '[' ? ']' : '}';
  // Balance de corchetes: un `;` dentro de una URL con token no debe cortar
  // el JSON a medias (los CDNs suelen usar `;` en la query).
  let depth = 0, inStr = false, quote = '', esc = false, end = -1;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue; }
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) { end = i + 1; break; }
  }
  if (end < 0) return [];
  try {
    const raw = JSON.parse(s.slice(start, end));
    const sections = Array.isArray(raw) ? raw : Object.values(raw || {});
    return sections.filter((x) => x && typeof x === 'object');
  } catch (_) {
    return [];
  }
}

function hasPuzzle(html) {
  return /POW_CHALLENGE\s*=/.test(String(html || '')) && /POW_DIFFICULTY\s*=/.test(String(html || ''));
}

/** Resuelve el hashcash y devuelve la clave AES (32 bytes) o null. */
function powKey(html) {
  const s = String(html || '');
  const challenge = (/POW_CHALLENGE\s*=\s*['"]([^'"]+)['"]/.exec(s) || [])[1];
  const difficulty = Number((/POW_DIFFICULTY\s*=\s*(\d+)/.exec(s) || [])[1]);
  const salt = (/POW_SALT\s*=\s*['"]([^'"]+)['"]/.exec(s) || [])[1] || '';
  if (!challenge || !Number.isFinite(difficulty) || difficulty < 0 || difficulty > 12) return null;
  const prefix = '0'.repeat(difficulty);
  const t0 = Date.now();
  for (let nonce = 0; nonce < MAX_NONCE; nonce++) {
    const h = crypto.createHash('sha256').update(challenge + nonce).digest('hex');
    if (h.startsWith(prefix)) {
      return crypto.createHash('sha256').update(challenge + nonce + salt).digest();
    }
    if ((nonce & 0x7ff) === 0 && Date.now() - t0 > MAX_POW_MS) break;
  }
  return null;
}

/** Un `link` puede ser URL directa, JWT-like o AES-256-CBC. */
function decodeLink(link, key) {
  const raw = String(link || '').trim().replace(/\\\//g, '/');
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return cleanUrl(raw);

  const parts = raw.split('.');
  if (parts.length === 3) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
      const inner = payload.link || payload.url || payload.file || payload.embed;
      if (inner && /^https?:\/\//i.test(String(inner))) return cleanUrl(inner);
    } catch (_) {}
  }

  if (key) {
    try {
      const buf = Buffer.from(raw, 'base64');
      if (buf.length > 32) {
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, buf.subarray(0, 16));
        const plain = Buffer.concat([
          decipher.update(buf.subarray(16)),
          decipher.final(),
        ]).toString('utf8').trim();
        if (/^https?:\/\//i.test(plain)) return cleanUrl(plain);
      }
    } catch (_) {}
  }
  return '';
}

function isDownload(server, url) {
  return DOWNLOAD_RE.test(String(server || '')) || DOWNLOAD_RE.test(String(url || ''));
}

/** Layout 1/2: `dataLink` con embeds cifrados, JWT o en claro. */
function parsePowEmbeds(html) {
  const sections = parseDataLink(html);
  if (!sections.length) return [];
  const key = hasPuzzle(html) ? powKey(html) : null;
  const out = [];
  for (const section of sections) {
    const lang = String(section.video_language || 'LAT').toUpperCase();
    for (const emb of (section.sortedEmbeds || [])) {
      if (!emb || typeof emb !== 'object') continue;
      if (emb.type && String(emb.type).toLowerCase() !== 'video') continue;
      const server = String(emb.servername || emb.server || '').trim();
      if (isDownload(server, '')) continue;
      const url = decodeLink(emb.link, key);
      if (!url || isDownload('', url)) continue;
      out.push({ url, server, lang });
    }
  }
  return out;
}

/** Layout 3: `/video/` con pestañas de idioma y `playServerVast(...)`. */
function parseVideoPage(html, pageUrl = '') {
  const s = String(html || '').replace(/\\\//g, '/');
  const tabs = {};
  const tabRe = /<li\b[^>]*data-lang="(\d+)"[^>]*>[\s\S]{0,300}?\/lang\/([A-Za-z]+)\.png/gi;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = tabRe.exec(s)) !== null) tabs[m[1]] = m[2].toUpperCase();

  const out = [];
  const push = (raw, langIndex) => {
    const url = cleanUrl(raw);
    if (!/^https?:\/\//i.test(url) || isDownload('', url)) return;
    const lang = tabs[String(langIndex)] || 'LAT';
    out.push({ url, server: hostOf(url), lang });
  };

  for (const re of [
    /playServerVast\(\s*['"]([^'"]+)['"]\s*\)[^>]{0,160}?data-lang="(\d+)"/gi,
    /data-lang="(\d+)"[^>]{0,160}?playServerVast\(\s*['"]([^'"]+)['"]\s*\)/gi,
  ]) {
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) {
      if (re.source.startsWith('data-lang')) push(m[2], m[1]);
      else push(m[1], m[2]);
    }
  }
  // Sin índice de idioma (variante sin pestañas).
  if (!out.length) {
    const re = /playServerVast\(\s*['"]([^'"]+)['"]\s*\)/gi;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1], 0);
  }
  return out;
}

/** Combina los layouts y, si ninguno encaja, hace una pasada genérica. */
function parseEmbeds(html, pageUrl = '') {
  let all = [...parsePowEmbeds(html), ...parseVideoPage(html, pageUrl)];
  if (!all.length) {
    const ownHost = hostOf(base());
    all = extractEmbeds(html, pageUrl)
      .filter((e) => hostOf(e.url) !== ownHost && !isDownload('', e.url))
      .map((e) => ({ url: e.url, server: hostOf(e.url), lang: 'LAT' }));
  }
  const seen = new Set();
  return all.filter((e) => {
    if (!e || !/^https?:\/\//i.test(e.url) || seen.has(e.url)) return false;
    seen.add(e.url);
    return true;
  });
}

/**
 * @param {object} opts
 * @param {string} opts.imdbId  tt1234567
 * @param {boolean} [opts.movie]
 * @param {number} [opts.season]
 * @param {number} [opts.episode]
 * @param {boolean} [opts.probe]  diagnóstico extra (lo usa /debug)
 * @returns {Promise<Array>} streams HLS (nunca rechaza)
 */
async function getStreams(opts = {}) {
  const want = {
    movie: !!opts.movie,
    season: Number(opts.season) || 1,
    episode: Number(opts.episode) || 1,
  };
  const slug = embedSlug(opts.imdbId, want);
  const diag = { site: KEY, slug, pages: [], embeds: 0, hls: 0, reason: null };
  if (!slug) {
    diag.reason = 'ID de IMDb inválido';
    return tagDiag([], diag);
  }
  const cacheKey = `${KEY}:${slug}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  let embeds = [];
  for (const url of pageUrls(slug)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const page = await getPageFallback(url, {
        timeoutMs: 12000,
        referer: `${base()}/`,
        headers: { Accept: 'text/html,application/xhtml+xml,*/*' },
      });
      diag.pages.push({ url: page.url || url, bytes: (page.body || '').length });
      // eslint-disable-next-line no-await-in-loop
      const found = parseEmbeds(page.body, page.url || url);
      if (found.length) { embeds = found; break; }
    } catch (e) {
      diag.pages.push({ url, error: e.message });
      log(KEY, `página ${url}:`, e.message);
    }
  }
  diag.embeds = embeds.length;
  if (!embeds.length) {
    diag.reason = 'sin embeds reconocibles (¿título no disponible o layout nuevo?)';
    return tagDiag([], diag);
  }

  // Se resuelve idioma por idioma, en orden de preferencia, y se corta en el
  // primero que de HLS: evita gastar el presupuesto en servidores que Stremio
  // no va a mostrar y mantiene una etiqueta de audio fiable.
  const groups = new Map();
  for (const e of embeds) {
    if (!groups.has(e.lang)) groups.set(e.lang, []);
    groups.get(e.lang).push(e);
  }
  const order = [...LANG_ORDER, ...[...groups.keys()].filter((l) => !LANG_ORDER.includes(l))];
  let list = [];
  let usedLang = 'LAT';
  for (const lang of order) {
    const group = groups.get(lang);
    if (!group || !group.length) continue;
    // eslint-disable-next-line no-await-in-loop
    const found = await resolveEmbedList(group.slice(0, 8), {
      referer: `${base()}/`,
      concurrency: 3,
      budgetMs: 18000,
      probe: !!opts.probe,
      serverHintFn: (e) => e.server || prettyServer(e.url),
    }).then((x) => x.map((r) => ({ ...r, lang }))).catch(() => []);
    diag[`lang_${lang}`] = found.length;
    if (found.length) { list = found; usedLang = lang; break; }
  }

  const out = list
    .filter((r) => r && isHlsUrl(r.url))
    .map((r) => ({
      ...r,
      quality: r.quality || qualityFromUrl(r.url),
      source: SOURCE,
      audio: LANG_LABELS[usedLang] || 'Latino',
      server: r.server || prettyServer(r.url),
      headers: r.headers || { Referer: `${base()}/` },
    }));
  diag.hls = out.length;
  tagDiag(out, diag);
  if (out.length) streamCache.set(cacheKey, out);
  return out;
}

module.exports = {
  SOURCE,
  KEY,
  base,
  embedSlug,
  pageUrls,
  parseDataLink,
  hasPuzzle,
  powKey,
  decodeLink,
  parsePowEmbeds,
  parseVideoPage,
  parseEmbeds,
  getStreams,
  streamCache,
  LANG_LABELS,
};
