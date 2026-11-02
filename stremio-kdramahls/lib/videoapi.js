'use strict';

/** VideoAPI.la public, documented iframe endpoints (TMDb IDs). */
const SOURCE = 'VideoAPI';
const KEY = 'vap';

function embedUrl({ tmdbId, movie, season, episode, anime } = {}) {
  const id = String(tmdbId || '').replace(/\D/g, '');
  if (!id) return '';
  if (movie) return `https://videoapi.la/e/movie/${id}`;
  const kind = anime ? 'anime' : 'tv';
  return `https://videoapi.la/e/${kind}/${id}/${Math.max(1, Number(season) || 1)}/${Math.max(1, Number(episode) || 1)}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{ kind: 'iframe', externalUrl: url, embedUrl: url, source: SOURCE, server: SOURCE, quality: 'Auto' }] : [];
}

module.exports = { SOURCE, KEY, embedUrl, getStreams };
