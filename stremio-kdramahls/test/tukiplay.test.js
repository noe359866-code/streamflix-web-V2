'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const tuki = require('../lib/tukiplay');

test('TukiPlay builds public movie and episode embeds without network/API key', () => {
  assert.equal(tuki.embedUrl({ tmdbId: '550', movie: true }), 'https://tukiplay.com/embed/movie/550');
  assert.equal(tuki.embedUrl({ tmdbId: '1396', season: 1, episode: 2 }), 'https://tukiplay.com/embed/tv/1396/1/2');
  assert.equal(tuki.embedUrl({ tmdbId: 'tt0137523', movie: true }), 'https://tukiplay.com/embed/movie/tt0137523');
  assert.equal(tuki.embedUrl({ tmdbId: 'not-an-id', movie: true }), '');
});
