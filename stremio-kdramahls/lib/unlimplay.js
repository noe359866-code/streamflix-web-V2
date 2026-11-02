'use strict';

// Rutas públicas /play/embed usadas por clientes de UnlimPlay.
const SOURCE = 'UnlimPlay';
const KEY = 'ulp';
function base() {
  return String(process.env.UNLIMPLAY_BASE || 'https://unlimplay.com').replace(/\/+$/, '');
}
function embedUrl({ tmdbId, movie, season, episode } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^\d+$/.test(id)) return '';
  if (movie) return `${base()}/play/embed/movie/${id}`;
  const params = new URLSearchParams({
    season: String(Math.max(1, Number(season) || 1)),
    episode: String(Math.max(1, Number(episode) || 1)),
  });
  return `${base()}/play/embed/tv/${id}?${params}`;
}
function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{ kind: 'iframe', externalUrl: url, embedUrl: url,
    source: SOURCE, server: SOURCE, quality: 'Auto' }] : [];
}
module.exports = { SOURCE, KEY, base, embedUrl, getStreams };
