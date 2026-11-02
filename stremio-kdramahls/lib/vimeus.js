'use strict';

/**
 * Vimeus public player embeds. The provider's API key is not a `view_key`.
 * v3.10.0: bases configurables y scraper estático ACTIVO por defecto
 * (`embedScraper.js`), sin crawls de catálogo ni ingeniería inversa
 * (prohibido en sus términos). Se apaga con `HYDRA_SCRAPE_EMBEDS=0`.
 */
const SOURCE = 'Vimeus';
const KEY = 'vim';

/** Origen configurable (rotación de dominios documentada por Vimeus). */
function base() {
  return String(process.env.VIMEUS_ORIGIN || 'https://vimeus.com').replace(/\/+$/, '');
}

/** Origen autorizado para el Referer/Origin del iframe. */
function referer() {
  return String(process.env.VIMEUS_REFERER || `${base()}/`).trim();
}

/**
 * `view_key` público del embed. Se puede pasar por URL o por entorno; el
 * valor por defecto es el del proyecto y SIEMPRE se redacta en logs/diag.
 */
function viewKeyValue(opts = {}) {
  return String(opts.viewKey || process.env.VIMEUS_VIEW_KEY || process.env.VIEW_KEY
    || 'ZHMM980um0nGHmucmzZXek8mTh-TmjNHyfrsZnlyBjY').trim();
}

function embedUrl({ tmdbId, movie, anime, season, episode, viewKey } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^(?:\d+|tt\d+)$/i.test(id)) return '';
  const idParam = /^tt\d+$/i.test(id) ? 'imdb' : 'tmdb';
  const params = new URLSearchParams({ [idParam]: id });
  const path = movie ? '/e/movie' : (anime ? '/e/anime' : '/e/serie');
  if (!movie && (season != null || episode != null)) {
    params.set('se', String(Math.max(1, Number(season) || 1)));
    params.set('ep', String(Math.max(1, Number(episode) || 1)));
  }
  // Vimeus requires a view_key on every web embed; BeamUp env can override
  // the private-project default without changing the source.
  const key = viewKeyValue({ viewKey });
  if (key) params.set('view_key', key);
  return `${base()}${path}?${params.toString()}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{ kind: 'iframe', externalUrl: url, embedUrl: url, source: SOURCE, server: SOURCE, quality: 'Auto' }] : [];
}

module.exports = { SOURCE, KEY, base, referer, viewKeyValue, embedUrl, getStreams };
