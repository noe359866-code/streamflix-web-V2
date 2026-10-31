'use strict';

/**
 * Emparejamiento título IMDb ↔ resultado de las webs y mapeo de episodios.
 * Todo aquí es puro (sin red) para poder testearlo.
 */

const { normText } = require('./util');
const { cleanName } = require('./imdb');

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'on', 'in', 'to', 'and', 'or', 'for', 'with', 'at',
  'is', 'my', 'me', 'you', 'your', 'his', 'her', 'their', 'our', 'it', 'its',
  'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas', 'y', 'o',
  'en', 'con', 'por', 'para', 'al', 'que', 'mi', 'tu', 'su', 'sus', 'se',
  'le', 'les', 'lo', 'es', 'son', 'da', 'do',
]);

/** Título de un resultado de las webs: limpia "Ver …", "Capítulo N", etc. */
function candidateTitle(value) {
  let s = cleanName(value);
  s = s.replace(/^ver\s+/i, '');
  s = s.replace(/\s+(?:cap[ií]tulo|episodio|ep\.?)\s*0*\d{1,4}\s*$/i, '');
  s = s.replace(/\s+temporada\s+\d{1,3}\s*$/i, '');
  s = s.replace(/\s*\(\s*\d{1,3}\s*(?:eps?|episodios?)\s*\)\s*$/i, '');
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Pista de temporada en el título de un resultado:
 *   "Squid Game season 3" -> 3
 *   "El Juego del Calamar 2 Latino" -> 2
 *   "Vincenzo" -> null
 * Ojo: solo es una pista para ORDENAR, no descarta resultados.
 */
function seasonMarker(title) {
  const t = String(title || '');
  const kw = /\b(?:season|temporada|parte|part)\s*0*(\d{1,2})\b/i.exec(t);
  if (kw) {
    const n = Number(kw[1]);
    if (n >= 1 && n <= 30) return n;
  }
  const cleaned = t
    .replace(/\s*[([][^)\]]*[)\]]\s*$/g, ' ')
    .replace(/\s*[-–|]?\s*(?:latino|sub\s*espa[ñn]ol|espa[ñn]ol|castellano|subtitulado)\s*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m = /\s0*(\d{1,2})$/i.exec(cleaned);
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1 || n > 30) return null;
  if (/\b(?:19|20)\d{2}$/.test(cleaned)) return null; // año, no temporada
  return n;
}

function tokenSet(text) {
  const words = normText(text).split(' ').filter((w) => w && w.length > 1);
  const meaningful = words.filter((w) => !STOPWORDS.has(w));
  return new Set(meaningful.length ? meaningful : words);
}

/**
 * Similitud 0..1 entre dos títulos.
 * - Iguales (normalizados) => 1
 * - Uno contiene al otro => ~0.86
 * - Si no, Jaccard / contención de palabras (ignora artículos y preposiciones)
 */
function titleSimilarity(a, b) {
  const na = normText(a);
  const nb = normText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.replace(/[^a-z0-9]/g, '') === nb.replace(/[^a-z0-9]/g, '')) return 0.98;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return 0.86;

  const A = tokenSet(na);
  const B = tokenSet(nb);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  if (!inter) return 0;
  const jaccard = inter / (A.size + B.size - inter);
  const containment = inter / Math.min(A.size, B.size);
  return Math.max(jaccard, containment * 0.9);
}

function bestSimilarity(names, title) {
  let best = 0;
  for (const n of names || []) {
    const s = titleSimilarity(n, title);
    if (s > best) best = s;
    if (best === 1) break;
  }
  return best;
}

/**
 * Puntúa y ordena resultados de una web.
 * `matchScore` = similitud de título; `score` añade año y posición del buscador.
 */
function rankMatches(names, list, { year = null, season = null } = {}) {
  const wantedYear = Number(year) || null;
  const wantedSeason = Number(season) || null;

  const rows = (Array.isArray(list) ? list : []).map((raw, index) => {
    const title = candidateTitle(raw && (raw.title || raw.name)) || '';
    let hintedSeason = Number(raw && raw.season);
    if (!Number.isFinite(hintedSeason) || hintedSeason <= 0) hintedSeason = seasonMarker(title);
    return { raw, index, title, matchScore: bestSimilarity(names, title), hintedSeason };
  });

  // Solo usamos la temporada como filtro si las pistas son coherentes: varias
  // fichas numeradas (el sitio separa temporadas) o una que coincide con la
  // pedida. Así un título como "Room No. 9" no se confunde con una temporada.
  const markers = new Set(rows.map((r) => r.hintedSeason).filter((n) => n != null));
  const seasonAware = !!(wantedSeason && markers.size
    && (markers.size >= 2 || markers.has(wantedSeason)));

  return rows.map(({ raw, index, title, matchScore, hintedSeason }) => {
    const candYear = Number(raw && raw.year) || null;
    // El "año" que da IMDb es el de la 1ª temporada: en temporadas > 1 no
    // sirve para comparar (los sitios ponen el año de emisión de esa temporada).
    const useYear = !wantedSeason || wantedSeason <= 1;
    let yearMatch = null;
    if (useYear && wantedYear && candYear) {
      yearMatch = Math.abs(wantedYear - candYear) <= 1;
    }

    let score = matchScore;
    if (yearMatch === true) score += 0.06;
    else if (yearMatch === false && matchScore < 0.9) score -= 0.12;

    const seasonMismatch = !!(seasonAware && hintedSeason != null && hintedSeason !== wantedSeason);
    if (seasonAware && hintedSeason != null) {
      // Los sitios suelen partir cada temporada en una ficha distinta:
      // "Squid Game season 3", "El Juego del Calamar 2 Latino", ...
      if (hintedSeason === wantedSeason) score += 0.15;
      else score -= 0.25;
    }

    score += Math.max(0, 0.08 - index * 0.02); // el buscador del sitio ya ordena
    return {
      ...raw, title, matchScore, yearMatch, seasonMatch: hintedSeason,
      seasonMismatch, seasonAware, score, rank: index,
    };
  }).sort((a, b) => (b.score - a.score) || (a.rank - b.rank));
}

/**
 * Elige los resultados que merecen intentarse.
 * - Fuerte: similitud >= 0.6
 * - Medio: similitud >= 0.42 y mismo año
 * - Único resultado del sitio con similitud >= 0.32 (el buscador ya filtró)
 */
function selectMatches(ranked, { max = 2, minStrong = 0.6, minMedium = 0.42, minSingle = 0.32 } = {}) {
  const all = Array.isArray(ranked) ? ranked : [];
  // No se usan fichas de OTRAS temporadas: devolverían el episodio equivocado.
  // Si todas las pistas apuntan a otra temporada, es mejor no devolver nada.
  const list = all.filter((r) => !r.seasonMismatch);
  const strong = list.filter((r) => r.matchScore >= minStrong).slice(0, max);
  if (strong.length) return strong;
  const medium = list.filter((r) => r.matchScore >= minMedium && r.yearMatch === true).slice(0, 1);
  if (medium.length) return medium;
  if (list.length === 1 && list[0].matchScore >= minSingle) return [list[0]];
  return [];
}

function videoEpisode(v) {
  const raw = v && (v.episode != null ? v.episode : (v.number != null ? v.number : v.ep));
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function videoSeason(v) {
  const n = Number(v && v.season);
  return Number.isFinite(n) ? n : 1;
}

/**
 * Traduce (temporada, episodio) de IMDb al episodio que existe en la ficha
 * de la web de origen.
 *
 * meta.videos: [{ season, episode }]
 * want: { season, episode, movie }
 * opts.absolute: nº absoluto de episodio según IMDb (para sitios que juntan
 *                todas las temporadas en la 1).
 * Devuelve { season, episode, exact, remapped?, absolute? } o null.
 */
function mapEpisode(meta, want = {}, opts = {}) {
  const videos = (meta && Array.isArray(meta.videos)) ? meta.videos : [];
  const s = Number(want.season);
  const e = Number(want.episode);
  const movie = want.movie === true || !Number.isFinite(s);

  if (!videos.length) {
    return { season: Number.isFinite(s) ? s : 1, episode: Number.isFinite(e) ? e : 0, exact: false };
  }

  if (movie) {
    const v = videos.find((x) => videoSeason(x) === 1 && videoEpisode(x) === 0) || videos[0];
    return { season: videoSeason(v), episode: videoEpisode(v), exact: true };
  }

  const bySeason = new Map();
  for (const v of videos) {
    const sn = videoSeason(v);
    const ep = videoEpisode(v);
    if (ep == null) continue;
    if (!bySeason.has(sn)) bySeason.set(sn, new Set());
    bySeason.get(sn).add(ep);
  }
  const seasons = [...bySeason.keys()].sort((a, b) => a - b);
  if (!seasons.length) return { season: s, episode: e, exact: false };

  if (bySeason.has(s) && bySeason.get(s).has(e)) return { season: s, episode: e, exact: true };

  // Sitio con una sola temporada: puede tener todas las temporadas juntas.
  if (seasons.length === 1) {
    const only = seasons[0];
    const abs = Number(opts.absolute);
    if (Number.isFinite(abs) && abs !== e && bySeason.get(only).has(abs)) {
      return { season: only, episode: abs, exact: false, absolute: true };
    }
    return { season: only, episode: e, exact: false };
  }

  if (bySeason.has(s)) return { season: s, episode: e, exact: false };

  // Temporada pedida no existe: prueba con el nº absoluto en cualquier temporada.
  const abs = Number(opts.absolute);
  if (Number.isFinite(abs)) {
    for (const sn of seasons) {
      if (bySeason.get(sn).has(abs)) return { season: sn, episode: abs, exact: false, absolute: true };
    }
  }
  return null;
}

module.exports = {
  STOPWORDS,
  candidateTitle,
  tokenSet,
  titleSimilarity,
  bestSimilarity,
  seasonMarker,
  rankMatches,
  selectMatches,
  mapEpisode,
};
