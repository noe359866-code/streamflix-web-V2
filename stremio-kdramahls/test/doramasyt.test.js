'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dyt = require('../lib/doramasyt');

test('slugOf/baseOf/watchUrl', () => {
  assert.equal(dyt.slugOf('/dorama/times-sub-espanol'), 'times-sub-espanol');
  assert.equal(dyt.slugOf('https://www.doramasyt.com/dorama/mouse-sub-espanol/'), 'mouse-sub-espanol');
  assert.equal(dyt.slugOf('/ver/times-episodio-1'), null);
  assert.equal(dyt.baseOf('times-sub-espanol'), 'times');
  assert.equal(dyt.watchUrl('times-sub-espanol', 3), 'https://www.doramasyt.com/ver/times-episodio-3');
});

test('parseCards: tarjetas con tipo serie/película', () => {
  const html = `
  <ul><li class="col">
    <a href="/dorama/times-sub-espanol"><img data-src="/thumbs/imagen/times.webp" /></a>
    <h3>Times</h3><span>Dorama</span>
  </li><li class="col">
    <a href="/dorama/exhuma-sub-espanol"><img src="/thumbs/imagen/exhuma.webp" /></a>
    <h3>Exhuma</h3><span>Pelicula</span>
  </li><li class="col">
    <a href="/ver/times-episodio-1"><h3>Ver Times Capítulo 1</h3></a>
  </li></ul>`;
  const cards = dyt.parseCards(html);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].slug, 'times-sub-espanol');
  assert.equal(cards[0].kind, 'series');
  assert.equal(cards[0].poster, 'https://www.doramasyt.com/thumbs/imagen/times.webp');
  assert.equal(cards[1].kind, 'movie');
});

test('parseShow: ficha con ajax + token', () => {
  const html = `
  <html><head><meta name="csrf-token" content="TOKEN123"></head><body>
  <h1 class="fs-2">Times</h1>
  <div class="mb-3">Un drama de misterio político. Ver menos</div>
  <img class="rounded-3" data-src="/thumbs/imagen/times.webp" />
  <img class="w-100" src="/thumbs/portada/times.webp" />
  <a href="/genero/misterio"><span>Misterio</span></a>
  <div class="caplist" data-ajax="/caplist/99"></div>
  <dt>Fecha de emisión:</dt><dd>20 de Febrero de 2021</dd>
  <dt>Tipo:</dt><dd>Dorama</dd>
  </body></html>`;
  const show = dyt.parseShow(html);
  assert.equal(show.title, 'Times');
  assert.equal(show.overview, 'Un drama de misterio político.');
  assert.equal(show.poster, 'https://www.doramasyt.com/thumbs/imagen/times.webp');
  assert.equal(show.backdrop, 'https://www.doramasyt.com/thumbs/portada/times.webp');
  assert.deepEqual(show.genres, ['Misterio']);
  assert.equal(show.ajax, '/caplist/99');
  assert.equal(show.token, 'TOKEN123');
  assert.equal(dyt.parseFacts(html).year, '2021');
});

test('parsePlayers + playerKeyOf + parseIframe', () => {
  const html = `
  <div class="player" data-key="https://www.doramasyt.com/reproductor?video="></div>
  <button class="btn play-video" data-player="abc==" data-usa-api="1">Filemoon</button>
  <button class="btn play-video" data-player="https://otro.com/e/x">Lulu</button>`;
  const players = dyt.parsePlayers(html);
  assert.equal(players.length, 2);
  assert.equal(players[0].name, 'Filemoon');
  assert.equal(players[0].usaApi, true);
  assert.equal(players[1].usaApi, false);
  assert.equal(dyt.playerKeyOf(html), 'https://www.doramasyt.com/reproductor?video=');
  assert.equal(dyt.parseIframe('<iframe src="https://filemoon.sx/e/abc"></iframe>'), 'https://filemoon.sx/e/abc');
  assert.equal(dyt.parseIframe('<div>sin iframe</div>'), null);
});

test('parseEpisodeNumbers: eps ascendente único', () => {
  assert.deepEqual(dyt.parseEpisodeNumbers({ eps: [{ num: 3 }, { num: 1 }, { num: 3 }] }), [1, 3]);
  assert.deepEqual(dyt.parseEpisodeNumbers('{"eps":[{"num":2}]}'), [2]);
  assert.deepEqual(dyt.parseEpisodeNumbers('no json'), []);
});

test('parseLatestEpisodes: del home a fichas', () => {
  const html = `<ul><li class="col">
    <a href="/ver/times-episodio-2"><img data-src="/thumbs/portada/times.webp" /></a>
    <h3>Ver Times Capítulo 2</h3>
  </li></ul>`;
  const out = dyt.parseLatestEpisodes(html);
  assert.equal(out.length, 1);
  assert.equal(out[0].slug, 'times-sub-espanol');
  assert.equal(out[0].episode, 2);
  assert.equal(out[0].title, 'Times');
});

test('parseDownloadLinks: saca los hosts de la sección Descargas', () => {
  const html = `
    <a href="https://filemoon.sx/d/5ee1dhb27ysg">Filemoon</a>
    <a href="https://mixdrop.is/e/9w4l6me8u0gnzr">Mixdrop</a>
    <a href="https://1cloudfile.com/2MRl5">Cloud</a>
    <a href="https://www.mediafire.com/file/x/file">Mediafire</a>`;
  const out = dyt.parseDownloadLinks(html);
  assert.deepEqual(out.map((o) => o.url), [
    'https://filemoon.sx/d/5ee1dhb27ysg',
    'https://mixdrop.is/e/9w4l6me8u0gnzr',
  ]);
});
