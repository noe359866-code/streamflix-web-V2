'use strict';

/** Public TukiPlay embed routes; no API key or scraping required. */
const SOURCE = 'TukiPlay';
const KEY = 'tuk';

function embedUrl({ tmdbId, movie, season, episode } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^(?:\d+|tt\d+)$/i.test(id)) return '';
  if (movie) return `https://tukiplay.com/embed/movie/${encodeURIComponent(id)}`;
  return `https://tukiplay.com/embed/tv/${encodeURIComponent(id)}/${Math.max(1, Number(season) || 1)}/${Math.max(1, Number(episode) || 1)}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{
    kind: 'iframe', externalUrl: url, embedUrl: url,
    source: SOURCE, server: SOURCE, quality: 'Auto',
  }] : [];
}

module.exports = { SOURCE, KEY, embedUrl, getStreams };
