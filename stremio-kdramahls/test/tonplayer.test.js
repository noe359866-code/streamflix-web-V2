'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ton = require('../lib/tonplayer');

test('TONPlayer uses documented public movie and TV playback routes', () => {
  assert.equal(ton.embedUrl({ tmdbId: '550', movie: true }), 'https://player.tonplayer.space/play/movie/550');
  assert.equal(ton.embedUrl({ tmdbId: '1399' }), 'https://player.tonplayer.space/play/tv/1399');
  assert.equal(ton.embedUrl({ tmdbId: '1399', season: 1, episode: 2 }), 'https://player.tonplayer.space/play/tv/1399/1/2');
  assert.equal(ton.embedUrl({ imdbId: 'tt0137523', movie: true }), 'https://player.tonplayer.space/play/movie/tt0137523');
  assert.equal(ton.embedUrl({ tmdbId: 'invalid', movie: true }), '');
});
