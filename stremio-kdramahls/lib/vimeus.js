'use strict';

/** Vimeus public player embeds. The provider's API key is not a view_key. */
const SOURCE = 'Vimeus';
const KEY = 'vim';

function embedUrl({ tmdbId, movie, anime, season, episode } = {}) {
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
  const viewKey = String(process.env.VIMEUS_VIEW_KEY || 'ZHMM980um0nGHmucmzZXek8mTh-TmjNHyfrsZnlyBjY').trim();
  if (viewKey) params.set('view_key', viewKey);
  return `https://vimeus.com${path}?${params.toString()}`;
}

function getStreams(opts = {}) {
  const url = embedUrl(opts);
  return url ? [{ kind: 'iframe', externalUrl: url, embedUrl: url, source: SOURCE, server: SOURCE, quality: 'Auto' }] : [];
}

module.exports = { SOURCE, KEY, embedUrl, getStreams };
