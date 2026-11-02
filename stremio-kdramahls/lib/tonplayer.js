'use strict';

/** TONPlayer documented public playback endpoints; no API key, configurable base. */
const SOURCE = 'TONPlayer';
const KEY = 'ton';

function base() {
  return String(process.env.TONPLAYER_BASE || 'https://player.tonplayer.space').replace(/\/+$/, '');
}

function contentId(value) {
  const id = String(value || '').trim();
  return /^(?:\d+|tt\d+)$/i.test(id) ? encodeURIComponent(id) : '';
}

function embedUrl({ tmdbId, imdbId, movie, season, episode } = {}) {
  const id = contentId(tmdbId || imdbId);
  if (!id) return '';
  if (movie) return `${base()}/play/movie/${id}`;
  const root = `${base()}/play/tv/${id}`;
  if (season == null && episode == null) return root;
  return `${root}/${Math.max(1, Number(season) || 1)}/${Math.max(1, Number(episode) || 1)}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{ kind: 'iframe', externalUrl: url, embedUrl: url, source: SOURCE, server: SOURCE, quality: 'Auto' }] : [];
}

module.exports = { SOURCE, KEY, base, contentId, embedUrl, getStreams };
