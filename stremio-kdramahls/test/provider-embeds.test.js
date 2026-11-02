'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const videoapi = require('../lib/videoapi');
const vimeus = require('../lib/vimeus');

test('VideoAPI uses documented TMDb iframe routes', () => {
  assert.equal(videoapi.embedUrl({ tmdbId: '550', movie: true }), 'https://videoapi.la/e/movie/550');
  assert.equal(videoapi.embedUrl({ tmdbId: '1399', season: 2, episode: 3 }), 'https://videoapi.la/e/tv/1399/2/3');
  assert.equal(videoapi.embedUrl({ tmdbId: '85937', season: 1, episode: 1, anime: true }), 'https://videoapi.la/e/anime/85937/1/1');
  assert.equal(videoapi.embedUrl({ tmdbId: 'x', movie: true }), '');
  assert.equal(videoapi.embedUrl({ tmdbId: '550', type: 'wwe' }), 'https://videoapi.la/e/wwe/550');
  assert.equal(videoapi.embedUrl({ tmdbId: '1399', type: 'novel', season: 2, episode: 3 }), 'https://videoapi.la/e/novel/1399/2/3');
});

test('Vimeus uses documented iframe query and optional server-side view key', () => {
  const previous = process.env.VIMEUS_VIEW_KEY;
  delete process.env.VIMEUS_VIEW_KEY;
  assert.match(vimeus.embedUrl({ tmdbId: '99861', movie: true }), /^https:\/\/vimeus\.com\/e\/movie\?tmdb=99861&view_key=/);
  assert.match(vimeus.embedUrl({ tmdbId: '110492', season: 1, episode: 1 }), /^https:\/\/vimeus\.com\/e\/serie\?tmdb=110492&se=1&ep=1&view_key=/);
  assert.match(vimeus.embedUrl({ tmdbId: 'tt0423731', anime: true, season: 2, episode: 3 }), /^https:\/\/vimeus\.com\/e\/anime\?imdb=tt0423731&se=2&ep=3&view_key=/);
  assert.ok(new URL(vimeus.embedUrl({ tmdbId: 'tt0159206' })).searchParams.get('view_key'));
  process.env.VIMEUS_VIEW_KEY = 'test-view-key';
  assert.match(vimeus.embedUrl({ tmdbId: '99861', movie: true }), /view_key=test-view-key/);
  if (previous === undefined) delete process.env.VIMEUS_VIEW_KEY;
  else process.env.VIMEUS_VIEW_KEY = previous;
});

test('VideoAPI y FacilitoPlay no convierten IDs IMDb ni basura en IDs TMDB', () => {
  const videoapi = require('../lib/videoapi');
  const facilitoplay = require('../lib/facilitoplay');
  for (const tmdbId of ['tt0903747', '550oops', '-55', '55/1']) {
    assert.equal(videoapi.embedUrl({ tmdbId, movie: true }), '');
    assert.equal(facilitoplay.embedUrl({ tmdbId, movie: true }), '');
  }
});
