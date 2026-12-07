'use strict';

/**
 * DoramasYT (https://www.doramasyt.com)
 * - Catálogo K-Drama: /genero/k-drama (?page=N, 24 tarjetas/página)
 * - En emisión: /emision
 * - Búsqueda: /buscar?q=
 * - Ficha: /dorama/<slug>  (slug termina en -sub-espanol)
 * - Episodio: /ver/<base>-episodio-<n>  (base = slug sin -sub-espanol)
 * - Episodios (caplist): POST al data-ajax del .caplist con _token (csrf)
 * - Players: <button class="play-video" data-player="..." data-usa-api="0|1">
 *   -> /reproductor?video=<valor> -> <iframe src=embed>
 */

const { getPage, postForm } = require('./http');
const { Cache } = require('./cache');
const { resolveEmbedList } = require('./resolvers');
const {
  decodeHtml, stripTags, absoluteUrl, hostOf, pMap,
  langOf, prettyServer, log, tagDiag,
} = require('./util');

const SITE = 'https://www.doramasyt.com';
const SOURCE = 'DoramasYT';
const PER_PAGE = 24;

const metaCache = new Cache(30 * 60 * 1000, 300);
const listCache = new Cache(10 * 60 * 1000, 200);
const epUrlCache = new Cache(30 * 60 * 1000, 1000); // `${slug}:${ep}` -> url exacta

// ---------------------------------------------------------------------------
// Parsers (regex, sin dependencias)
// ---------------------------------------------------------------------------

function slugOf(href) {
  const m = /\/dorama\/([a-z0-9-]+)\/?(?:[?#].*)?$/i.exec(String(href || ''));
  return m ? m[1] : null;
}

function baseOf(slug) {
  return String(slug || '').replace(/-sub-espanol$/, '');
}

function watchUrl(slug, n) {
  return `${SITE}/ver/${baseOf(slug)}-episodio-${Number(n)}`;
}

/** Tarjetas <li class="col">: { slug, title, poster, kind }. */
function parseCards(html) {
  const out = [];
  const seen = new Set();
  const src = String(html || '');
  const re = /<li\b[^>]*class="[^"]*\bcol\b[^"]*"[^>]*>([\s\S]*?)<\/li>/g;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const block = m[1];
    const href = (/<a\b[^>]*\bhref="([^"]+)"/.exec(block) || [])[1];
    const slug = slugOf(href);
    const title = stripTags((/<h3[^>]*>([\s\S]*?)<\/h3>/.exec(block) || [])[1]);
    if (!slug || !title || seen.has(slug)) continue;
    const img = (/<img\b[^>]*\bdata-src="([^"]+)"/.exec(block) || /<img\b[^>]*\bsrc="([^"]+)"/.exec(block) || [])[1];
    const isMovie = /pel[íi]cula/i.test(block);
    seen.add(slug);
    out.push({
      slug,
      title,
      poster: img && !/capblank/i.test(img) ? absoluteUrl(decodeHtml(img), SITE + '/') : undefined,
      kind: isMovie ? 'movie' : 'series',
    });
  }
  return out;
}

/** "Capítulos actualizados" del home -> shows con su episodio más nuevo. */
function parseLatestEpisodes(html) {
  const out = [];
  const seen = new Set();
  const src = String(html || '');
  const re = /<li\b[^>]*class="[^"]*\bcol\b[^"]*"[^>]*>([\s\S]*?)<\/li>/g;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const block = m[1];
    const href = (/<a\b[^>]*\bhref="([^"]+)"/.exec(block) || [])[1] || '';
    const ep = /\/ver\/([a-z0-9-]+)-episodio-(\d+)\/?(?:[?#].*)?$/i.exec(href);
    if (!ep) continue;
    const slug = `${ep[1]}-sub-espanol`;
    if (seen.has(slug)) continue;
    seen.add(slug);
    const raw = stripTags((/<h3[^>]*>([\s\S]*?)<\/h3>/.exec(block) || [])[1]);
    const title = raw.replace(/^ver\s+/i, '').replace(/\s+cap[íi]tulo\s+\d+\s*$/i, '').trim();
    if (!title) continue;
    const img = (/<img\b[^>]*\bdata-src="([^"]+)"/.exec(block) || [])[1];
    out.push({
      slug, title, episode: Number(ep[2]),
      poster: img && !/capblank/i.test(img) ? absoluteUrl(decodeHtml(img), SITE + '/') : undefined,
      kind: 'series',
    });
  }
  return out;
}

function parseShow(html) {
  const s = String(html || '');
  const grab = (re) => stripTags((re.exec(s) || [])[1]);
  const imgs = [...s.matchAll(/<img\b[^>]*>/g)].map((mm) => mm[0]).map((tag) => ({
    cls: (/\bclass="([^"]*)"/.exec(tag) || [])[1] || '',
    src: (/\bdata-src="([^"]+)"/.exec(tag) || /\bsrc="([^"]+)"/.exec(tag) || [])[1],
  }));
  const poster = (imgs.find((i) => /\brounded-3\b/.test(i.cls) && i.src) || {}).src;
  const backdrop = (imgs.find((i) => /\bw-100\b/.test(i.cls) && !/\brounded-3\b/.test(i.cls) && i.src && !/capblank/i.test(i.src)) || {}).src;
  const abs = (u) => (u && !/capblank/i.test(u) ? absoluteUrl(decodeHtml(u), SITE + '/') : undefined);
  const genres = [...s.matchAll(/<a\b[^>]*\bhref="[^"]*\/genero\/[^"]*"[^>]*>\s*<span[^>]*>([^<]+)<\/span>/g)]
    .map((mm) => decodeHtml(mm[1]).trim()).filter(Boolean);
  return {
    title: grab(/class="[^"]*\bfs-2\b[^"]*"[^>]*>([\s\S]*?)<\//),
    overview: grab(/<div class="[^"]*\bmb-3\b[^"]*"[^>]*>([\s\S]*?)<\/div>/).replace(/\s*ver menos\s*$/i, ''),
    poster: abs(poster),
    backdrop: abs(backdrop),
    genres: [...new Set(genres)].slice(0, 6),
    ajax: decodeHtml((/\bdata-ajax="([^"]+)"/.exec(s) || [])[1] || ''),
    token: (/<meta\s+name="csrf-token"\s+content="([^"]+)"/.exec(s) || /<meta\s+content="([^"]+)"\s+name="csrf-token"/.exec(s) || [])[1] || '',
  };
}

function parseFacts(html) {
  const facts = {};
  for (const m of String(html || '').matchAll(/<dt[^>]*>\s*([^<:]+):?\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) {
    facts[stripTags(m[1]).toLowerCase()] = stripTags(m[2]);
  }
  const aired = facts['fecha de emisión'] || facts['fecha de emision'] || '';
  const year = ((/\b((?:19|20)\d{2})\b/.exec(aired) || [])[1]) || '';
  return { type: facts.tipo || '', year };
}

/** Players del episodio: [{ name, value, usaApi }]. */
function parsePlayers(html) {
  const out = [];
  const src = String(html || '');
  const re = /<button\b[^>]*\bclass="[^"]*\bplay-video\b[^"]*"[^>]*>/g;
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const tag = m[0];
    const value = (/\bdata-player="([^"]+)"/.exec(tag) || [])[1];
    if (!value) continue;
    // el nombre está entre <button...> y </button>
    const end = src.indexOf('</button>', m.index);
    const inner = end > 0 ? src.slice(m.index + tag.length, end) : '';
    const name = stripTags(inner) || 'Servidor';
    const usaApi = (/\bdata-usa-api="([^"]*)"/.exec(tag) || [])[1] === '1';
    out.push({ name, value: decodeHtml(value), usaApi });
  }
  return out;
}

/**
 * Enlaces de la sección "Descargas" del episodio.
 *
 * Son páginas de descarga del mismo host (filemoon.sx/d/…, mixdrop, 1cloudfile…)
 * que a veces sí sirven el HLS cuando el embed está limitado. Se usan como
 * candidatos de último recurso, con prioridad baja.
 */
function parseDownloadLinks(html) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi;
  const src = String(html || '');
  let m;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(src)) !== null) {
    const url = m[1];
    if (seen.has(url)) continue;
    if (!/filemoon|mixdrop|ok\.ru|uqload|voe|streamwish|earnvids|streamhg|dood|streamtape|vidhide/i.test(url)) continue;
    if (!/\/(d|e|embed|v)\/|videoembed|embed-/i.test(url)) continue;
    seen.add(url);
    out.push({ url, name: stripTags(m[2]) || hostOf(url) });
    if (out.length >= 6) break;
  }
  return out;
}

/** Clave del reproductor embebido (<... class="...player..." data-key="...">). */
function playerKeyOf(html) {
  const s = String(html || '');
  const m = /<[^>]*class=["'][^"']*player[^"']*["'][^>]*data-key=["']([^"']+)["']/i.exec(s)
    || /<[^>]*data-key=["']([^"']+)["'][^>]*class=["'][^"']*player/i.exec(s);
  return m ? decodeHtml(m[1]) : '';
}

function parseIframe(html) {
  const m = /<iframe\b[^>]*\bsrc="([^"]+)"/i.exec(String(html || ''));
  return m ? decodeHtml(m[1]) : null;
}

function parseEpisodeNumbers(json) {
  let o = json;
  if (typeof json === 'string') { try { o = JSON.parse(json); } catch (_) { return []; } }
  const nums = (o && Array.isArray(o.eps) ? o.eps : [])
    .map((e) => Number(e && e.num))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return [...new Set(nums)].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// Listados y búsqueda
// ---------------------------------------------------------------------------

async function fetchCardsPage(path, page) {
  const sep = path.includes('?') ? '&' : '?';
  const mk = (param) => `${SITE}${path}${page > 1 ? `${sep}${param}=${page}` : ''}`;
  // Parámetro principal ?page= (probado en producción por plugins); fallback ?p=
  let cards = parseCards((await getPage(mk('page'), { referer: SITE + '/' })).body);
  if (page > 1 && !cards.length) {
    try {
      cards = parseCards((await getPage(mk('p'), { referer: SITE + '/' })).body);
    } catch (_) {}
  }
  return cards.filter((c) => c.kind === 'series');
}

async function catalogKDrama(page) {
  return listCache.getOrSet(`dyt:kdrama:${page}`, () => fetchCardsPage('/genero/k-drama', page));
}

async function catalogEmision(page) {
  return listCache.getOrSet(`dyt:emision:${page}`, () => fetchCardsPage('/emision', page));
}

async function searchShows(q) {
  const query = String(q || '').trim();
  if (query.length < 2) return [];
  return listCache.getOrSet(`dyt:search:${query.toLowerCase()}`, async () => {
    const page = await getPage(`${SITE}/buscar?q=${encodeURIComponent(query)}`, { referer: SITE + '/' });
    return parseCards(page.body).filter((c) => c.kind === 'series').slice(0, 12);
  });
}

// ---------------------------------------------------------------------------
// Ficha + episodios (caplist)
// ---------------------------------------------------------------------------

async function fetchCaps(slug, show, detailUrl) {
  const caps = []; // [{ n, url }]
  if (!show.ajax) return caps;
  const ajaxUrl = absoluteUrl(show.ajax, detailUrl);
  if (!ajaxUrl) return caps;
  const tokenPart = show.token ? `_token=${encodeURIComponent(show.token)}` : '';

  const first = await postForm(ajaxUrl, tokenPart, { referer: detailUrl });
  const data = first.json;
  if (!data || typeof data !== 'object') {
    // Algunas respuestas traen solo {eps:[{num}]} sin caps paginadas
    const nums = parseEpisodeNumbers(first.text);
    return nums.map((n) => ({ n, url: watchUrl(slug, n) }));
  }
  const total = Array.isArray(data.eps) ? data.eps.length : 0;
  const perPage = Number(data.perpage || total || 24) || 24;
  const pages = Math.max(1, Math.min(20, Math.ceil(total / perPage)));
  const paginateUrl = absoluteUrl(data.paginate_url || ajaxUrl, detailUrl) || ajaxUrl;

  for (let p = 1; p <= pages; p++) {
    const body = (tokenPart ? `${tokenPart}&` : '') + `p=${p}`;
    // eslint-disable-next-line no-await-in-loop
    const r = await postForm(paginateUrl, body, { referer: detailUrl });
    const d = r.json;
    const list = d && Array.isArray(d.caps) ? d.caps : [];
    for (const cap of list) {
      const n = Number(cap && (cap.episodio ?? cap.num ?? cap.episode));
      if (!Number.isFinite(n) || n < 0 || n > 500) continue;
      const url = absoluteUrl(cap.url || watchUrl(slug, n), detailUrl) || watchUrl(slug, n);
      caps.push({ n, url });
    }
    if (!list.length) break;
  }
  // Dedupe por número, orden ascendente
  const byNum = new Map();
  for (const c of caps) if (!byNum.has(c.n)) byNum.set(c.n, c.url);
  return [...byNum.entries()].map(([n, url]) => ({ n, url })).sort((a, b) => a.n - b.n);
}

/** Fallback si el caplist falla: sondea /ver/<base>-episodio-N en bloques. */
async function probeEpisodes(slug, budgetMs = 15000) {
  const base = baseOf(slug);
  const found = [];
  const deadline = Date.now() + budgetMs;
  const CHUNK = 8;
  let start = 1;
  for (let round = 0; round < 8; round++) {
    if (Date.now() > deadline) break;
    const nums = [];
    for (let i = 0; i < CHUNK; i++) nums.push(start + i);
    // eslint-disable-next-line no-await-in-loop
    const res = await pMap(nums, async (n) => {
      if (Date.now() > deadline) return null;
      try {
        const p = await getPage(watchUrl(slug, n), { referer: `${SITE}/dorama/${slug}`, timeoutMs: 8000 });
        return /data-player=|play-video/i.test(p.body) ? n : null;
      } catch (_) {
        return null;
      }
    }, CHUNK);
    const hits = res.filter((x) => x != null);
    found.push(...hits);
    if (hits.length < CHUNK) break; // hueco: fin probable
    start += CHUNK;
  }
  return [...new Set(found)].sort((a, b) => a - b).map((n) => ({ n, url: watchUrl(slug, n) }));
}

async function getMeta(slug) {
  return metaCache.getOrSet(`dyt:meta:${slug}`, async () => {
    const detailUrl = `${SITE}/dorama/${slug}`;
    const page = await getPage(detailUrl, { referer: SITE + '/' });
    const show = parseShow(page.body);
    const facts = parseFacts(page.body);
    if (!show.title) throw new Error(`Ficha no encontrada: ${slug}`);

    let caps = [];
    try {
      caps = await fetchCaps(slug, show, detailUrl);
    } catch (e) {
      log(SOURCE, 'caplist falló, sondeando:', e.message);
    }
    if (!caps.length) {
      try {
        caps = await probeEpisodes(slug);
      } catch (_) {}
    }
    // Películas: episodio 0 (algunas 1)
    if (!caps.length && /pel[íi]cula/i.test(facts.type)) {
      caps = [{ n: 0, url: watchUrl(slug, 0) }];
    }
    if (!caps.length) throw new Error(`Sin episodios: ${slug}`);

    for (const c of caps) epUrlCache.set(`${slug}:${c.n}`, c.url);

    const audio = langOf(`${slug} ${show.title}`);
    const genres = [...new Set(['K-Drama', ...(show.genres || [])])];
    const videos = caps.map((c) => ({
      id: `kd:dyt:${slug}:1:${c.n}`,
      title: c.n === 0 ? 'Película' : `Episodio ${c.n}`,
      season: 1,
      episode: c.n,
      thumbnail: show.backdrop,
      released: facts.year ? `${facts.year}-01-01` : undefined,
    }));

    return {
      id: `kd:dyt:${slug}`,
      type: 'series',
      name: show.title,
      poster: show.poster,
      posterShape: 'poster',
      background: show.backdrop,
      description: `${audio} · Fuente: ${SOURCE}\n\n${show.overview || 'Sin sinopsis.'}`,
      genres,
      releaseInfo: facts.year || '',
      videos,
    };
  });
}

function cachedEpUrl(slug, ep) {
  return epUrlCache.get(`${slug}:${ep}`);
}

// ---------------------------------------------------------------------------
// Streams HLS
// ---------------------------------------------------------------------------

/** Servidores MP4 conocidos que se saltan sin descargar (HLS-only). */
const SKIP_PLAYERS = /(mixdrop|mxdrop|streamtape|mp4upload|dood|uqload|okru|ok\.ru|sendvid)/i;
/** Prioridad HLS: filemoon/do7go/lulu primero. */
function playerRank(name) {
  const n = String(name || '').toLowerCase();
  if (/filemoon/.test(n)) return 0;
  if (/do7go|ds2play|vidhide/.test(n)) return 1;
  if (/streamwish|wish|flaswish/.test(n)) return 2;
  if (/lulu/.test(n)) return 3;
  if (/listeamed|cybervynx/.test(n)) return 4;
  if (/voe/.test(n)) return 5;
  return 6;
}

function decodeB64(s) {
  try {
    let v = String(s || '').trim().replace(/\s/g, '');
    if (!v || v.length % 4 === 1 || !/^[A-Za-z0-9+/=_-]+$/.test(v)) return '';
    v = v.replace(/-/g, '+').replace(/_/g, '/');
    while (v.length % 4) v += '=';
    const t = Buffer.from(v, 'base64').toString('utf8');
    return /^[\x20-\x7Eáéíóúñü¿¡]+$/.test(t) ? t : '';
  } catch (_) {
    return '';
  }
}

async function openPlayer(player, epUrl, key) {
  // 1) /reproductor?video= (flujo oficial)
  const repUrl = `${SITE}/reproductor?video=${encodeURIComponent(player.value)}`;
  try {
    const rep = await getPage(repUrl, { referer: epUrl, timeoutMs: 12000 });
    const src = parseIframe(rep.body);
    if (src) {
      const abs = absoluteUrl(src, rep.url);
      if (abs && /^https?:\/\//i.test(abs)) return { url: abs, player: player.name };
    }
  } catch (e) {
    log(SOURCE, 'reproductor falló para', player.name, '-', e.message);
  }
  // 2) data-usa-api=1: clave + valor
  if (player.usaApi && key) {
    const direct = `${key}${player.value}&player=${encodeURIComponent(player.name)}`;
    if (/^https?:\/\//i.test(direct)) {
      try {
        const p = await getPage(direct, { referer: epUrl, timeoutMs: 10000 });
        const src = parseIframe(p.body) || (p.directMedia ? p.url : null);
        const abs = src && absoluteUrl(src, p.url);
        if (abs && /^https?:\/\//i.test(abs)) return { url: abs, player: player.name };
      } catch (_) {}
    }
  }
  // 3) el valor en sí (URL o base64 de URL)
  const raw = String(player.value || '');
  if (/^https?:\/\//i.test(raw)) return { url: raw, player: player.name };
  const dec = decodeB64(raw);
  if (/^https?:\/\//i.test(dec)) return { url: dec, player: player.name };
  const m = /[?&]url=([^#&]+)/i.exec(dec || raw);
  if (m) {
    try {
      const u = decodeURIComponent(m[1]);
      if (/^https?:\/\//i.test(u)) return { url: u, player: player.name };
    } catch (_) {}
  }
  return null;
}

async function getStreams(slug, episode, opts = {}) {
  const ep = Number(episode);
  const base = baseOf(slug);
  const candidates = [];
  const cached = cachedEpUrl(slug, ep);
  if (cached) candidates.push(cached);
  candidates.push(`${SITE}/ver/${base}-episodio-${ep}`);
  if (!candidates.includes(`${SITE}/ver/${base}-capitulo-${ep}`)) {
    candidates.push(`${SITE}/ver/${base}-capitulo-${ep}`);
  }

  let html = '';
  let epUrl = candidates[0];
  let lastErr = null;
  for (const u of candidates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const p = await getPage(u, { referer: `${SITE}/dorama/${slug}`, timeoutMs: 12000 });
      if (/data-player=/i.test(p.body)) {
        html = p.body;
        epUrl = p.url;
        break;
      }
      if (!html) { html = p.body; epUrl = p.url; }
    } catch (e) {
      lastErr = e;
    }
  }
  if (!html) throw lastErr || new Error('Episodio no encontrado');

  const key = playerKeyOf(html);
  const allPlayers = parsePlayers(html);
  const diag = {
    page: epUrl,
    pageChars: html.length,
    hasPlayerAttr: /data-player=/i.test(html),
    players: allPlayers.map((p) => p.name).slice(0, 12),
    skipped: allPlayers.filter((p) => SKIP_PLAYERS.test(p.name)).map((p) => p.name).slice(0, 12),
    opened: 0,
    embeds: 0,
    hls: 0,
    reason: null,
  };
  let players = allPlayers.filter((p) => !SKIP_PLAYERS.test(p.name));
  if (!players.length) {
    log(SOURCE, 'sin players HLS viables en', epUrl);
    diag.reason = allPlayers.length ? 'todos los players están en la lista de descartados' : 'la página del episodio no tiene players';
    return tagDiag([], diag);
  }
  players = players.sort((a, b) => playerRank(a.name) - playerRank(b.name)).slice(0, 6);

  // Abrir players (reproductor -> embed) con concurrencia
  const opened = (await pMap(players, (pl) => openPlayer(pl, epUrl, key), 3))
    .filter(Boolean)
    .slice(0, 8);
  diag.opened = opened.length;
  if (!opened.length) {
    // Sin players: probar los enlaces de descarga del propio episodio
    const dl = parseDownloadLinks(html);
    diag.downloads = dl.map((d) => d.url);
    if (!dl.length) {
      diag.reason = 'ningún reproductor devolvió un embed';
      return tagDiag([], diag);
    }
    const resolvedDl = await resolveEmbedList(
      dl.map((d) => ({ url: d.url, server: prettyServer(hostOf(d.url)), referer: epUrl })),
      { referer: epUrl, concurrency: 2, budgetMs: 14000, probe: !!opts.probe }
    );
    diag.resolve = resolvedDl && resolvedDl.diag ? resolvedDl.diag : null;
    diag.hls = resolvedDl.length;
    if (!resolvedDl.length) {
      diag.reason = 'ni los players ni las descargas devolvieron .m3u8';
      return tagDiag([], diag);
    }
    const audioDl = langOf(`${slug} ${stripTags((/<title>([^<]*)/.exec(html) || [])[1])}`);
    return tagDiag(resolvedDl.map((r) => ({
      ...r, audio: audioDl, source: SOURCE, slug, episode: ep,
    })), diag);
  }

  const audio = langOf(`${slug} ${stripTags((/<title>([^<]*)/.exec(html) || [])[1])}`);
  const embeds = opened.map((o) => ({ url: o.url, server: prettyServer(o.player && /filemoon|do7go|lulu|voe|mixdrop|cybervynx|listeamed/i.test(o.player) ? o.player : hostOf(o.url)), referer: epUrl }));
  diag.embeds = embeds.length;
  let resolved = await resolveEmbedList(embeds, {
    referer: epUrl, concurrency: 3, budgetMs: 22000, probe: !!opts.probe,
  });
  diag.resolve = resolved && resolved.diag ? resolved.diag : null;
  diag.hls = resolved.length;

  // Plan B: los enlaces de descarga del episodio (otro endpoint del mismo host)
  let extra = [];
  if (!resolved.length) {
    const dl = parseDownloadLinks(html);
    diag.downloads = dl.map((d) => d.url);
    if (dl.length) {
      extra = await resolveEmbedList(
        dl.map((d) => ({ url: d.url, server: prettyServer(hostOf(d.url)), referer: epUrl })),
        { referer: epUrl, concurrency: 2, budgetMs: 14000, probe: !!opts.probe }
      );
      if (extra.length) diag.hls = extra.length;
    }
  }
  if (!resolved.length && !extra.length) diag.reason = 'los embeds no devolvieron .m3u8';
  return tagDiag(resolved.map((r) => ({ ...r, audio, source: SOURCE, slug, episode: ep })), diag);
}

module.exports = {
  SITE,
  parseDownloadLinks,
  SOURCE,
  PER_PAGE,
  slugOf,
  baseOf,
  watchUrl,
  parseCards,
  parseLatestEpisodes,
  parseShow,
  parseFacts,
  parsePlayers,
  playerKeyOf,
  parseIframe,
  parseEpisodeNumbers,
  catalogKDrama,
  catalogEmision,
  searchShows,
  getMeta,
  getStreams,
  cachedEpUrl,
};
