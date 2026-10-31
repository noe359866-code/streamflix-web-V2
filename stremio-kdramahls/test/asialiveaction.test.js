'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ala = require('../lib/asialiveaction');

test('parseTvAnchors: solo /tv/ con título y póster', () => {
  const html = `
  <a href="https://asialiveaction.com/tv/232766t1-mercy-for-none-sub-espanol/">
    <img src="https://image.tmdb.org/t/p/w300/x.jpg" alt="Mercy for None" />
  </a>
  <a href="https://asialiveaction.com/pelicula/123-x-sub-espanol/">Peli</a>
  <a href="https://asialiveaction.com/tv/119769t2-taxi-driver-temporada-2-sub-espanol/">Taxi Driver | Temporada 2</a>`;
  const out = ala.parseTvAnchors(html);
  assert.equal(out.length, 2);
  assert.equal(out[0].tmdbId, '232766');
  assert.equal(out[0].season, 1);
  assert.equal(out[0].slug, 'mercy-for-none-sub-espanol');
  assert.equal(out[0].title, 'Mercy for None');
  assert.equal(out[0].poster, 'https://image.tmdb.org/t/p/w300/x.jpg');
  assert.equal(out[1].season, 2);
});

test('parseEpisodeAnchors: nº desde el texto (el código no es el nº)', () => {
  const html = `
  <a href="https://asialiveaction.com/e/27/232766t1/0016301/">Mercy for None <b>Episodio 1</b> hace 1 año</a>
  <a href="https://asialiveaction.com/e/27/232766t1/0016327/">Mercy for None <b>Episodio 7 Final</b></a>
  <a href="https://asialiveaction.com/e/27/999t1/0000001/">Otro <b>Episodio 1</b></a>`;
  const out = ala.parseEpisodeAnchors(html, '232766', 1);
  assert.deepEqual(out.map((o) => o.n), [1, 7]);
  assert.ok(out[0].url.endsWith('/e/27/232766t1/0016301/'));
});

test('parseAllVideos: JSON sin ejecutar JS', () => {
  const html = `<script>var allVideos = {"SUB":[["Filemoon","https://filemoon.sx/e/aaa"],["X","\${video[1]}"]]};</script>`;
  const out = ala.parseAllVideos(html, 'https://asialiveaction.com/e/1/2t1/3/');
  assert.deepEqual(out, ['https://filemoon.sx/e/aaa']);
  const html2 = `<script>var allVideos = {"SUB":[{"name":"Filemoon","1":"https://filemoon.sx/e/bbb"}]};</script>`;
  assert.deepEqual(ala.parseAllVideos(html2, 'https://asialiveaction.com/'), ['https://filemoon.sx/e/bbb']);
});

test('parseAllVideos: sin variable -> vacío', () => {
  assert.deepEqual(ala.parseAllVideos('<div>nada</div>', 'https://asialiveaction.com/'), []);
});

test('parseMetaBasics: título/sinopsis/póster/año', () => {
  const html = `<html><head>
  <title>▷ Mercy for None (2025) Ver Online Sub Español – Asia Live Action</title>
  <meta property="og:description" content="Nam Ki Joon regresa al mundo de las pandillas." />
  <meta property="og:image" content="https://image.tmdb.org/t/p/w500/poster.jpg" />
  </head><body>
  <img src="https://image.tmdb.org/t/p/w1920_and_h800_multi_faces/back.jpg" />
  <a href="/navegacion/?estreno[]=2025">2025</a>
  </body></html>`;
  const b = ala.parseMetaBasics(html);
  assert.equal(b.title, 'Mercy for None (2025)');
  assert.ok(b.overview.includes('pandillas'));
  assert.equal(b.poster, 'https://image.tmdb.org/t/p/w500/poster.jpg');
  assert.ok(b.backdrop.includes('w1920'));
  assert.equal(b.year, '2025');
});
