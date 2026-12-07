'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isHlsUrl, qualityFromUrl, absoluteUrl, stripTags,
  prettyServer, langOf, pMap,
} = require('../lib/util');

test('isHlsUrl: solo .m3u8', () => {
  assert.equal(isHlsUrl('https://cdn.example.com/v/playlist.m3u8'), true);
  assert.equal(isHlsUrl('https://cdn.example.com/v/index.m3u8?token=abc&e=123'), true);
  assert.equal(isHlsUrl('https://cdn.example.com/v/MASTER.M3U8'), true);
  assert.equal(isHlsUrl('https://cdn.example.com/v/movie.mp4'), false);
  assert.equal(isHlsUrl('https://cdn.example.com/v/movie.mkv'), false);
  assert.equal(isHlsUrl('https://cdn.example.com/v/manifest.mpd'), false);
  assert.equal(isHlsUrl('https://cdn.example.com/m3u8/list'), false);
  assert.equal(isHlsUrl(''), false);
  assert.equal(isHlsUrl(null), false);
  assert.equal(isHlsUrl('javascript:alert(1).m3u8'), false);
});

test('qualityFromUrl: solo marcadores explícitos', () => {
  assert.equal(qualityFromUrl('https://x.com/720p/index.m3u8'), '720p');
  assert.equal(qualityFromUrl('https://x.com/v_1080p.m3u8'), '1080p');
  assert.equal(qualityFromUrl('https://x.com/4k/master.m3u8'), '4K');
  assert.equal(qualityFromUrl('https://x.com/abc123/master.m3u8'), 'Auto');
  assert.equal(qualityFromUrl('https://x.com/hls/playlist.m3u8?token=720'), 'Auto');
});

test('absoluteUrl: resuelve variantes', () => {
  assert.equal(absoluteUrl('/ver/x', 'https://www.doramasyt.com/dorama/y'), 'https://www.doramasyt.com/ver/x');
  assert.equal(absoluteUrl('//cdn.com/a.m3u8', 'https://x.com/'), 'https://cdn.com/a.m3u8');
  assert.equal(absoluteUrl('https://a.com/b', 'https://x.com/'), 'https://a.com/b');
  assert.equal(absoluteUrl('${video[1]}', 'https://x.com/'), null);
  assert.equal(absoluteUrl('javascript:void(0)', 'https://x.com/'), null);
  assert.equal(absoluteUrl('', 'https://x.com/'), null);
});

test('stripTags: limpia HTML', () => {
  assert.equal(stripTags('<h3>Ver <b>Times</b> Cap&iacute;tulo 1</h3>'), 'Ver Times Capítulo 1');
});

test('prettyServer: nombres conocidos', () => {
  assert.equal(prettyServer('https://filemoon.sx/e/abc'), 'Filemoon');
  assert.equal(prettyServer('https://do7go.com/e/abc'), 'Do7Go');
  assert.equal(prettyServer('https://flaswish.com/e/abc'), 'FlasWish');
  assert.equal(prettyServer('https://lulu.st/e/abc'), 'Lulu');
  assert.equal(prettyServer('https://cybervynx.example/e/abc'), 'CyberVynx');
});

test('langOf: detecta audio', () => {
  assert.equal(langOf('vincenzo-latino-sub-espanol'), 'Latino');
  assert.equal(langOf('jerarquia-castellano-sub-espanol'), 'Castellano');
  assert.equal(langOf('times-sub-espanol'), 'Sub Español');
});

test('pMap: nunca rechaza y respeta orden', async () => {
  const out = await pMap([1, 2, 3, 4], async (n) => {
    if (n === 3) throw new Error('x');
    return n * 2;
  }, 2);
  assert.deepEqual(out, [2, 4, null, 8]);
});
