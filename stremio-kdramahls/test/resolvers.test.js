'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  tryUnpack, unpackAll, collectM3u8, parseJwTracks,
  classify, iframeSrcs,
} = require('../lib/resolvers');

test('tryUnpack: desempaqueta payload radix 36', () => {
  // "1 0" con symtab ['hola','mundo'] en base36: 1->mundo, 0->hola
  const out = tryUnpack('1 0', 36, ['hola', 'mundo']);
  assert.equal(out, 'mundo hola');
});

test('unpackAll: encuentra y desempaqueta bloques eval', () => {
  const html = `<script>eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c])}}return p}('0 1',2,2,'hola|mundo'.split('|'),0,{}))</script>`;
  const out = unpackAll(html);
  assert.equal(out.length, 1);
  assert.equal(out[0], 'hola mundo');
});

test('unpackAll: sin bloques -> vacío', () => {
  assert.deepEqual(unpackAll('<html><body>hola</body></html>'), []);
});

test('collectM3u8: absolutas, claves JW y relativas', () => {
  const html = `
    var x = {file:"https://cdn.a.com/hls/720p.m3u8?token=1"};
    sources: [{file: 'https://cdn.b.com/master.m3u8'}],
    "hls4": "/hls/abc/playlist.m3u8",
    <a href="https://cdn.c.com/v.mp4">mp4 se ignora</a>
  `;
  const urls = collectM3u8(html, 'https://do7go.com/e/xyz');
  assert.ok(urls.includes('https://cdn.a.com/hls/720p.m3u8?token=1'));
  assert.ok(urls.includes('https://cdn.b.com/master.m3u8'));
  assert.ok(urls.includes('https://do7go.com/hls/abc/playlist.m3u8'));
  assert.ok(!urls.some((u) => u.endsWith('.mp4')));
});

test('parseJwTracks: extrae subtítulos vtt/srt con idioma', () => {
  const js = `tracks:[{file:"https://cdn.a.com/es.vtt",kind:"captions",label:"Español"},{file:"https://cdn.a.com/en.srt",kind:"subtitles",label:"English"},{file:"https://cdn.a.com/thumb.jpg",kind:"thumbnails"}]`;
  const tracks = parseJwTracks(js, 'https://cdn.a.com/');
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].lang, 'spa');
  assert.equal(tracks[1].lang, 'eng');
  assert.ok(tracks[0].url.endsWith('.vtt'));
});

test('classify: familias y saltos mp4', () => {
  assert.equal(classify('filemoon.sx'), 'filemoon');
  assert.equal(classify('do7go.com'), 'vidhide');
  assert.equal(classify('ds2play.com'), 'vidhide');
  assert.equal(classify('flaswish.com'), 'streamwish');
  assert.equal(classify('lulu.st'), 'lulu');
  assert.equal(classify('voe.sx'), 'voe');
  assert.equal(classify('xxx.byse.live'), 'byse');
  assert.equal(classify('mixdrop.to'), 'skip');
  assert.equal(classify('streamtape.com'), 'skip');
  assert.equal(classify('mp4upload.com'), 'skip');
  assert.equal(classify('doodstream.com'), 'skip');
  assert.equal(classify('ok.ru'), 'okru');
  assert.equal(classify('cybervynx.com'), 'generic');
  assert.equal(classify('listeamed.net'), 'generic');
});

test('iframeSrcs: ignora sociales y vacíos', () => {
  const html = `
    <iframe src="https://www.facebook.com/plugins/like.php"></iframe>
    <iframe src=""></iframe>
    <iframe data-src="https://filemoon.sx/e/abc123"></iframe>
    <iframe src="https://do7go.com/e/xyz"></iframe>
  `;
  const out = iframeSrcs(html, 'https://site.com/');
  assert.deepEqual(out, ['https://filemoon.sx/e/abc123', 'https://do7go.com/e/xyz']);
});

test('unescapeJs: decodifica \\uXXXX, \\xXX y \\/', () => {
  const { unescapeJs } = require('../lib/resolvers');
  assert.equal(unescapeJs('\\u002Fhls\\/x.m3u8'), '/hls/x.m3u8');
  assert.equal(unescapeJs('\\x2Fhls\\x2Fy.m3u8'), '/hls/y.m3u8');
});

test('collectM3u8: relativas entre comillas', () => {
  const { collectM3u8 } = require('../lib/resolvers');
  const urls = collectM3u8('var p = "hls/a.m3u8?token=1";', 'https://h.com/player/');
  assert.deepEqual(urls, ['https://h.com/player/hls/a.m3u8?token=1']);
});

test('collectM3u8: claves sin comillas (hls2 = ...)', () => {
  const { collectM3u8 } = require('../lib/resolvers');
  const urls = collectM3u8('x = {hls2: "https://c.com/b.m3u8"};', 'https://h.com/');
  assert.deepEqual(urls, ['https://c.com/b.m3u8']);
});

test('collectFromAtob: decodifica y escanea', () => {
  const { collectFromAtob } = require('../lib/resolvers');
  const b64 = Buffer.from('https://cdn.x.com/w.m3u8').toString('base64');
  assert.deepEqual(collectFromAtob(`f = atob("${b64}");`, 'https://h.com/'), ['https://cdn.x.com/w.m3u8']);
  assert.deepEqual(collectFromAtob('atob("bm8tdmlkZW8=");', 'https://h.com/'), []);
});

test('collectFromMediaTags: <video>/<source> solo m3u8', () => {
  const { collectFromMediaTags } = require('../lib/resolvers');
  const html = '<video><source src="https://c.com/a.m3u8"><source src="https://c.com/b.mp4"></video>';
  assert.deepEqual(collectFromMediaTags(html, 'https://h.com/'), ['https://c.com/a.m3u8']);
});

test('wrapperRedirect: meta refresh y JS location', () => {
  const { wrapperRedirect } = require('../lib/resolvers');
  assert.equal(
    wrapperRedirect('<meta http-equiv="refresh" content="0;url=https://real.com/e/1">', 'https://w.com/'),
    'https://real.com/e/1'
  );
  assert.equal(
    wrapperRedirect('<script>window.location = "https://real.com/e/2";</script>', 'https://w.com/'),
    'https://real.com/e/2'
  );
  assert.equal(
    wrapperRedirect('<script>location.replace(\'/e/3\')</script>', 'https://w.com/x'),
    'https://w.com/e/3'
  );
  assert.equal(wrapperRedirect('<div>sin redirect</div>', 'https://w.com/'), null);
});

test('isDeadPage: detecta errores, ignora páginas grandes', () => {
  const { isDeadPage } = require('../lib/resolvers');
  assert.equal(isDeadPage('<html><body><h1>File Not Found</h1></body></html>'), true);
  assert.equal(isDeadPage('<div>jwplayer setup file:"x"</div>'.padEnd(100)), false);
  assert.equal(isDeadPage('x'.repeat(30000) + 'deleted'), false);
});

test('parsePlayerSources + labelQuality', () => {
  const { parsePlayerSources, labelQuality } = require('../lib/resolvers');
  const js = 'sources:[{file:"https://c.com/720.m3u8",label:"720p"},{file:"/hls/1080.m3u8",label:"1080p HD"}]';
  const pairs = parsePlayerSources(js, 'https://f.com/e/x');
  assert.equal(pairs.length, 2);
  assert.equal(pairs[1].url, 'https://f.com/hls/1080.m3u8');
  assert.equal(labelQuality(pairs[0].label), '720p');
  assert.equal(labelQuality(pairs[1].label), '1080p');
  assert.equal(labelQuality('4K Ultra'), '4K');
  assert.equal(labelQuality('HD'), null);
  assert.equal(labelQuality('Auto'), null);
});

test('parseHlsRenditions + renditionQuality', () => {
  const { parseHlsRenditions, renditionQuality } = require('../lib/resolvers');
  const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"
720/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080
1080/index.m3u8`;
  const r = parseHlsRenditions(master);
  assert.equal(r.isMaster, true);
  assert.equal(r.isMedia, false);
  assert.equal(renditionQuality(r), '1080p');

  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg1.ts';
  const rm = parseHlsRenditions(media);
  assert.equal(rm.isMaster, false);
  assert.equal(rm.isMedia, true);
  assert.equal(renditionQuality(rm), null);

  assert.equal(renditionQuality({ variants: [{ bandwidth: 5000000, width: 0, height: 0 }] }), '720p');
  assert.equal(renditionQuality({ variants: [{ bandwidth: 20000000, width: 0, height: 0 }] }), '4K');
  assert.equal(renditionQuality({ variants: [] }), null);
});

test('classify: packed y okru nuevos', () => {
  assert.equal(classify('filelions.to'), 'packed');
  assert.equal(classify('vidguard.to'), 'packed');
  assert.equal(classify('ok.ru'), 'okru');
  assert.equal(classify('doodstream.com'), 'skip');
});

// ---- verifyAndLabel con fetch simulado ----

function stubFetch(handler) {
  const orig = global.fetch;
  global.fetch = handler;
  return () => { global.fetch = orig; };
}

function fakeRes({ status = 200, text = '', url = 'https://cdn.x.com/a.m3u8' }) {
  const buf = Buffer.from(text);
  let sent = false;
  return {
    status, url,
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: buf };
        },
        cancel: async () => { sent = true; },
      }),
    },
  };
}

test('fetchHeadText: envía Range y corta el cuerpo', async () => {
  const { fetchHeadText } = require('../lib/resolvers');
  let seenHeaders = null;
  const restore = stubFetch(async (url, init) => {
    seenHeaders = init.headers;
    return fakeRes({ text: '#EXTM3U\n#EXTINF:10,\nx.ts' });
  });
  try {
    const r = await fetchHeadText('https://cdn.x.com/a.m3u8', { Referer: 'https://f.com/' }, 32768, 3000);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('#EXTM3U'));
    assert.equal(seenHeaders.Range, 'bytes=0-32767');
    assert.equal(seenHeaders.Referer, 'https://f.com/');
  } finally {
    restore();
  }
});

test('verifyAndLabel: master real mejora calidad', async () => {
  const { verifyAndLabel } = require('../lib/resolvers');
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080\n1080/index.m3u8';
  const restore = stubFetch(async () => fakeRes({ text: master }));
  try {
    const r = await verifyAndLabel({ url: 'https://cdn.x.com/a.m3u8', quality: 'Auto', headers: {} });
    assert.deepEqual(r, { keep: true, quality: '1080p' });
  } finally {
    restore();
  }
});

test('verifyAndLabel: 404 y basura-200 se descartan', async () => {
  const { verifyAndLabel } = require('../lib/resolvers');
  let restore = stubFetch(async () => fakeRes({ status: 404, text: 'not found' }));
  try {
    assert.deepEqual(await verifyAndLabel({ url: 'https://cdn.x.com/a.m3u8' }), { keep: false });
  } finally {
    restore();
  }
  restore = stubFetch(async () => fakeRes({ status: 200, text: '<html>error page</html>' }));
  try {
    assert.deepEqual(await verifyAndLabel({ url: 'https://cdn.x.com/a.m3u8' }), { keep: false });
  } finally {
    restore();
  }
});

test('verifyAndLabel: fail-open en timeout, 403 y vacío', async () => {
  const { verifyAndLabel } = require('../lib/resolvers');
  let restore = stubFetch(async () => { throw new Error('boom'); });
  try {
    assert.deepEqual(await verifyAndLabel({ url: 'https://cdn.x.com/a.m3u8' }), { keep: true });
  } finally {
    restore();
  }
  restore = stubFetch(async () => fakeRes({ status: 403, text: 'forbidden' }));
  try {
    assert.deepEqual(await verifyAndLabel({ url: 'https://cdn.x.com/a.m3u8' }), { keep: true });
  } finally {
    restore();
  }
  restore = stubFetch(async () => fakeRes({ status: 200, text: '' }));
  try {
    assert.deepEqual(await verifyAndLabel({ url: 'https://cdn.x.com/a.m3u8' }), { keep: true });
  } finally {
    restore();
  }
});
