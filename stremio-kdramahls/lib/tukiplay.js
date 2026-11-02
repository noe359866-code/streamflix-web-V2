'use strict';

/** Public TukiPlay embed routes; configurable base for the static HLS scraper. */
const SOURCE = 'TukiPlay';
const KEY = 'tuk';

function base() {
  return String(process.env.TUKIPLAY_BASE || 'https://tukiplay.com').replace(/\/+$/, '');
}

function embedUrl({ tmdbId, movie, season, episode } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^(?:\d+|tt\d+)$/i.test(id)) return '';
  if (movie) return `${base()}/embed/movie/${encodeURIComponent(id)}`;
  return `${base()}/embed/tv/${encodeURIComponent(id)}/${Math.max(1, Number(season) || 1)}/${Math.max(1, Number(episode) || 1)}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{
    kind: 'iframe', externalUrl: url, embedUrl: url,
    source: SOURCE, server: SOURCE, quality: 'Auto',
  }] : [];
}

module.exports = { SOURCE, KEY, base, embedUrl, getStreams };
