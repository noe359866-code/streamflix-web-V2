'use strict';

const test = require('node:test');
const assert = require('node:assert');

const bl = require('../lib/blocklist');
const { detectChallenge } = bl;

test('detectChallenge: desafío de Cloudflare', () => {
  const html = '<html><head><title>Just a moment...</title></head>'
    + '<body><div id="cf-challenge-running">Checking your browser</div></body></html>';
  assert.equal(detectChallenge(200, html), 'cloudflare-challenge');
});

test('detectChallenge: 403 / 429 / 401', () => {
  assert.equal(detectChallenge(403, ''), 'http-403');
  assert.equal(detectChallenge(429, ''), 'http-429');
  assert.equal(detectChallenge(401, ''), 'http-401');
});

test('detectChallenge: una página normal no es bloqueo', () => {
  const html = '<html><body><h1>Vincenzo</h1><p>'
    + 'x'.repeat(4000)
    + '</p></body></html>';
  assert.equal(detectChallenge(200, html), null);
});

test('detectChallenge: JSON de la API no es bloqueo', () => {
  assert.equal(detectChallenge(200, '{"streams":[]}'), null);
});

test('blocklist: bloquear, consultar y caducar', () => {
  bl._reset();
  assert.equal(bl.isBlocked('filemoon.sx'), false);
  bl.blockHost('filemoon.sx', { ms: 50, why: 'test', status: 403 });
  assert.equal(bl.isBlocked('filemoon.sx'), true);
  assert.equal(bl.isBlocked('FILEMOON.SX'), true, 'el host no distingue mayúsculas');

  const list = bl.blockedHosts();
  assert.equal(list.length, 1);
  assert.equal(list[0].host, 'filemoon.sx');
  assert.equal(list[0].status, 403);

  bl.unblockHost('filemoon.sx');
  assert.equal(bl.isBlocked('filemoon.sx'), false);
  assert.deepEqual(bl.blockedHosts(), []);
});

test('blocklist: el bloqueo caduca solo', async () => {
  bl._reset();
  bl.blockHost('voe.sx', { ms: 30 });
  assert.equal(bl.isBlocked('voe.sx'), true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(bl.isBlocked('voe.sx'), false);
});

test('blocklist: no crece sin límite', () => {
  bl._reset();
  for (let i = 0; i < 600; i++) bl.blockHost(`host${i}.test`, { ms: 5000 });
  assert.ok(bl.blockedHosts().length <= 500);
  bl._reset();
});
