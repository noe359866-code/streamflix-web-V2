'use strict';

/** VideoAPI.la public, documented iframe endpoints (TMDb IDs) + generator alias. */
const SOURCE = 'VideoAPI';
const KEY = 'vap';

function base() {
  return String(process.env.VIDEOAPI_BASE || 'https://videoapi.la').replace(/\/+$/, '');
}

function embedUrl({ tmdbId, movie, season, episode, anime, type } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^\d+$/.test(id)) return '';
  const raw = String(type || (anime ? 'anime' : 'tv')).toLowerCase();
  const kind = /^(?:movie|tv|anime|novel|wwe)$/.test(raw) ? raw : 'tv';
  if (movie || kind === 'movie' || kind === 'wwe') {
    return `${base()}/e/${movie ? 'movie' : kind}/${id}`;
  }
  return `${base()}/e/${kind}/${id}/${Math.max(1, Number(season) || 1)}/${Math.max(1, Number(episode) || 1)}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{ kind: 'iframe', externalUrl: url, embedUrl: url, source: SOURCE, server: SOURCE, quality: 'Auto' }] : [];
}

module.exports = { SOURCE, KEY, base, embedUrl, getStreams };
