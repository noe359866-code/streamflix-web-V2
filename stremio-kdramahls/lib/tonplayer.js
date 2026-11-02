'use strict';

/** TONPlayer documented public playback endpoints; no API key required. */
const SOURCE = 'TONPlayer';
const KEY = 'ton';

function contentId(value) {
  const id = String(value || '').trim();
  return /^(?:\d+|tt\d+)$/i.test(id) ? encodeURIComponent(id) : '';
}

function embedUrl({ tmdbId, imdbId, movie, season, episode } = {}) {
  const id = contentId(tmdbId || imdbId);
  if (!id) return '';
  if (movie) return `https://player.tonplayer.space/play/movie/${id}`;
  const root = `https://player.tonplayer.space/play/tv/${id}`;
  if (season == null && episode == null) return root;
  return `${root}/${Math.max(1, Number(season) || 1)}/${Math.max(1, Number(episode) || 1)}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{ kind: 'iframe', externalUrl: url, embedUrl: url, source: SOURCE, server: SOURCE, quality: 'Auto' }] : [];
}

module.exports = { SOURCE, KEY, contentId, embedUrl, getStreams };
