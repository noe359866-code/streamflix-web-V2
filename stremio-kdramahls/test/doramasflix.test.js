'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dfx = require('../lib/doramasflix');

test('countryOf: Corea vs otros vs desconocido', () => {
  assert.equal(dfx.countryOf('<span>COREA DEL SUR</span>'), 'KR');
  assert.equal(dfx.countryOf('<div>CHINA</div>'), 'OTHER');
  assert.equal(dfx.countryOf('<div>JAPÓN</div>'), 'OTHER');
  assert.equal(dfx.countryOf('Es un dorama de China del año 2026'), 'OTHER');
  assert.equal(dfx.countryOf('Es un dorama de Corea del año 2025'), 'KR');
  assert.equal(dfx.countryOf('<html>sin datos</html>'), 'UNKNOWN');
});

test('scanEpisodeLinks: /episodios/slug-SxE', () => {
  const text = 'x /episodios/tigers-sniff-the-rose-1x31 y /episodios/tigers-sniff-the-rose-1x32 '
    + '/episodios/otro-drama-2x1 /episodios/tigers-sniff-the-rose-1x31';
  const out = dfx.scanEpisodeLinks(text, 'tigers-sniff-the-rose');
  assert.deepEqual(out, [{ s: 1, e: 31 }, { s: 1, e: 32 }]);
});

test('scanSeasonLinks: /temporadas/slug-N', () => {
  const out = dfx.scanSeasonLinks('a /temporadas/mi-drama-2 b /temporadas/mi-drama-1', 'mi-drama');
  assert.deepEqual(out, [1, 2]);
});

test('extractEmbedLinks: iframes + "link" del NEXT_DATA', () => {
  const html = `
    <iframe src="https://filemoon.sx/e/aaa"></iframe>
    <iframe src="https://doramasflix.co/x"></iframe>
    <script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"apolloState":{
      "ROOT_QUERY.listProblems({})": {"server": {"json": {"link": "https://ds2play.com/e/bbb", "server": "DS2Play"}}}
    }}}}</script>`;
  const out = dfx.extractEmbedLinks(html);
  const urls = out.map((o) => o.url);
  assert.ok(urls.includes('https://filemoon.sx/e/aaa'));
  assert.ok(urls.includes('https://ds2play.com/e/bbb'));
  assert.ok(!urls.some((u) => u.includes('doramasflix.co')));
});

test('unwrapNextImages + pickArt: póster y fondo TMDB', () => {
  const html = `
    <img src="/_next/image?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw342%2Fposter.jpg&w=100" />
    <img src="/_next/image?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw1280%2Fback.jpg&w=100" />`;
  const imgs = dfx.unwrapNextImages(html);
  assert.deepEqual(imgs, [
    'https://image.tmdb.org/t/p/w342/poster.jpg',
    'https://image.tmdb.org/t/p/w1280/back.jpg',
  ]);
  const art = dfx.pickArt(imgs);
  assert.equal(art.poster, 'https://image.tmdb.org/t/p/w342/poster.jpg');
  assert.equal(art.backdrop, 'https://image.tmdb.org/t/p/w1280/back.jpg');
});

test('MIRRORS: incluye .co, .in y Doramasia con sus rutas', () => {
  const keys = dfx.MIRRORS.map((m) => m.key);
  assert.deepEqual(keys, ['dfx', 'dfi', 'dsa']);
  const dfi = dfx.MIRRORS.find((m) => m.key === 'dfi');
  assert.equal(dfi.base, 'https://doramasflix.in');
  assert.equal(dfi.detailPath, '/doramas-online/');
  assert.ok(dfi.episodePaths.includes('/episodios/'));
  const dsa = dfx.MIRRORS.find((m) => m.key === 'dsa');
  assert.equal(dsa.base, 'https://doramasia.com');
});

test('createSource: una fuente por espejo con su etiqueta', () => {
  for (const m of dfx.MIRRORS) {
    const src = dfx.createSource(m);
    assert.equal(src.label, m.label);
    assert.equal(src.key, `dfx-${m.key}`);
    assert.equal(typeof src.getStreams, 'function');
  }
});

test('scanEpisodeUrls: reconoce /capitulos/ y /episodios/', () => {
  const text = '<a href="/capitulos/vincenzo-1x3">a</a><a href="/episodios/otro-2x5/">b</a>';
  const out = dfx.scanEpisodeUrls(text, 'vincenzo');
  assert.equal(out.get('1x3'), '/capitulos/vincenzo-1x3');
});
