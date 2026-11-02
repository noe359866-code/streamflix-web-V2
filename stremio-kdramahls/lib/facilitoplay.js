'use strict';

/**
 * FacilitoPlay (https://facilitoplay.com) — proveedor de reproductor EMBEBIDO.
 *
 * Documentación oficial: https://facilitoplay.com/#endpoints
 *                        https://facilitoplay.com/documentacion#rutas
 *
 *   GET /e/pelicula/{tmdb_id}
 *   GET /e/serie/{tmdb_id}/{temporada}/{episodio}
 *   GET /e/anime/{tmdb_id}/{temporada}/{episodio}   (anime con numeración TMDB)
 *
 * A diferencia de los demás proveedores, FacilitoPlay NO publica enlaces
 * directos (.mp4/.m3u8): la documentación lo dice explícitamente ("si tu panel
 * pide un enlace directo… pega el código del iframe") y su política de uso
 * prohíbe recorrer el catálogo con robots, precargar títulos u ocultar el
 * iframe. Por eso este módulo NO hace peticiones al reproductor ni intenta
 * extraer HLS: v3.9.0 revisó la documentación de nuevo y lo dejó FUERA del
 * scraper de embeds (`lib/embedScraper.js` devuelve el motivo sin abrir red).
 * Solo construye la URL documentada y la devuelve como
 * `externalUrl` (Stremio la abre en el navegador) / `embedUrl` (la web la
 * muestra en un iframe visible cuando el usuario pulsa el botón).
 *
 * Parámetros opcionales documentados: `color`, `fondo` e `imagen` (hex sin #).
 */

const SOURCE = 'FacilitoPlay';
const KEY = 'fpy';

function base() {
  return String(process.env.FACILITOPLAY_BASE || 'https://facilitoplay.com').replace(/\/+$/, '');
}

/** Opciones de personalización opcionales, todas documentadas. */
function optionsQuery() {
  const q = new URLSearchParams();
  const color = String(process.env.FACILITOPLAY_COLOR || '').replace(/^#/, '');
  const fondo = String(process.env.FACILITOPLAY_FONDO || '').replace(/^#/, '');
  const imagen = String(process.env.FACILITOPLAY_IMAGEN || '').trim();
  if (/^[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(color)) q.set('color', color);
  if (/^[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(fondo)) q.set('fondo', fondo);
  if (/^(?:0|1)$/.test(imagen)) q.set('imagen', imagen);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/**
 * Construye la ruta documentada a partir del ID de TMDB.
 * @returns {string} URL absoluta o '' si falta el ID
 */
function embedUrl(opts = {}) {
  const id = String(opts.tmdbId || '').trim();
  if (!/^\d+$/.test(id)) return '';
  const season = Math.max(1, Number(opts.season) || 1);
  const episode = Math.max(1, Number(opts.episode) || 1);
  let path;
  if (opts.movie) path = `/e/pelicula/${id}`;
  else if (opts.anime) path = `/e/anime/${id}/${season}/${episode}`;
  else path = `/e/serie/${id}/${season}/${episode}`;
  return `${base()}${path}${optionsQuery()}`;
}

/**
 * No hay red: devuelve un descriptor de embed para el pipeline.
 * `kind: 'iframe'` es la marca que permite al pipeline dejar pasar un stream
 * que no es HLS, y a `addon.js` emitir `externalUrl` en vez de `url`.
 *
 * @returns {Array<object>} 0 o 1 streams
 */
function getStreams(opts = {}) {
  const url = embedUrl(opts);
  if (!url) return [];
  return [{
    kind: 'iframe',
    externalUrl: url,
    embedUrl: url,
    source: SOURCE,
    server: SOURCE,
    quality: 'Auto',
    audio: 'Latino / Castellano / Sub Español',
    note: 'Reproductor embebido: se abre en el navegador y necesita Referer de la página',
  }];
}

module.exports = { SOURCE, KEY, base, optionsQuery, embedUrl, getStreams };
