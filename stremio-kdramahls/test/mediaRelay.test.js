'use strict';

/**
 * Relay firmado de HLS/MP4. Usa un origen HTTP local y `allowPrivate:true`
 * SOLO en tests; en producción el relay bloquea SSRF y no acepta 127.0.0.1.
 */

process.env.PUBLIC_BASE_URL = 'https://hydra.test';
process.env.HYDRA_RELAY_SECRET = 'test-secret';
delete process.env.HYDRA_RELAY;
delete process.env.HYDRA_RELAY_VIDEO;

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mediaRelay = require('../lib/mediaRelay');
const { withRequestBase, currentBase } = require('../lib/publicBase');
const { toStream } = require('../addon');

const BASE = 'https://hydra.test';
const HLS = 'https://cdn.example.com/hls/master.m3u8?token=abc';
const HEADERS = {
  Referer: 'https://embed.example.com/',
  Origin: 'https://embed.example.com',
  'User-Agent': 'Mozilla/5.0',
  'X-No-Pasar': 'no',
};

function withEnv(values, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(values)) {
    saved.set(k, process.env[k]);
    if (v == null) delete process.env[k];
    else process.env[k] = String(v);
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

function close(...servers) {
  for (const s of servers) {
    try { s.close(); } catch (_) { /* noop */ }
  }
}

test('relay: activo por defecto para HLS, opcional para vídeo directo', () => {
  assert.equal(mediaRelay.relayEnabled(), true);
  assert.equal(mediaRelay.videoRelayEnabled(), false);
  const s = mediaRelay.relayStatus();
  assert.equal(s.enabled, true);
  assert.equal(s.video, false);
  assert.equal(s.secret, 'env');
});

test('relay: la base pública de cada petición llega a toStream', () => {
  assert.equal(currentBase(), BASE);
  withRequestBase('https://otro-host.test', () => {
    assert.equal(currentBase(), 'https://otro-host.test');
    const st = toStream({ url: HLS, headers: HEADERS });
    assert.ok(st.url.startsWith('https://otro-host.test/relay.m3u8?t='));
  });
  assert.equal(currentBase(), BASE, 'se restaura al salir del contexto');
});

test('relay: token HMAC, cabeceras limpias, caducidad y anti-SSRF', () => {
  const url = mediaRelay.relayUrl(HLS, HEADERS, BASE);
  assert.ok(url.startsWith(`${BASE}/relay.m3u8?t=`));
  assert.equal(mediaRelay.isRelayUrl(url), true);

  const u = new URL(url);
  const data = mediaRelay.verifyToken(u.searchParams.get('t'));
  assert.ok(data);
  assert.equal(data.u, HLS);
  assert.equal(data.h.Referer, 'https://embed.example.com/');
  assert.equal(data.h.Origin, 'https://embed.example.com');
  assert.equal(data.h['User-Agent'], 'Mozilla/5.0');
  assert.equal(data.h['X-No-Pasar'], undefined, 'solo cabeceras permitidas');

  const tampered = `${u.searchParams.get('t')}x`;
  assert.equal(mediaRelay.verifyToken(tampered), null);
  assert.equal(mediaRelay.verifyToken(''), null);
  assert.equal(mediaRelay.verifyToken('a.b'), null);

  const expired = new URL(mediaRelay.relayUrl(HLS, HEADERS, BASE, { ttlMs: -1000 }));
  assert.equal(mediaRelay.verifyToken(expired.searchParams.get('t')), null);

  const privateUrl = 'http://127.0.0.1:9/x.m3u8';
  assert.equal(mediaRelay.relayUrl(privateUrl, {}, BASE), privateUrl, 'SSRF bloqueado');
  const allowed = new URL(mediaRelay.relayUrl(privateUrl, {}, BASE, { allowPrivate: true }));
  assert.ok(mediaRelay.verifyToken(allowed.searchParams.get('t'), { allowPrivate: true }));
});

test('relay: reescribe variantes, segmentos, claves y mapas del m3u8', () => {
  const manifest = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.key"',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000',
    'variant.m3u8',
    'seg0.ts',
    'https://cdn.example.com/abs/seg1.ts',
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
  const rewritten = mediaRelay.rewritePlaylist(manifest, HLS, HEADERS, BASE);
  const lines = rewritten.split('\n');

  assert.match(lines[2], /URI="https:\/\/hydra\.test\/relay\.m3u8\?t=/);
  assert.match(lines[3], /URI="https:\/\/hydra\.test\/relay\.mp4\?t=/);
  assert.equal(lines[4], '#EXT-X-STREAM-INF:BANDWIDTH=1000');
  assert.ok(lines[5].startsWith(`${BASE}/relay.m3u8?t=`));
  assert.ok(lines[6].startsWith(`${BASE}/relay.ts?t=`));
  assert.ok(lines[7].startsWith(`${BASE}/relay.ts?t=`));
  assert.equal(lines[8], '#EXT-X-ENDLIST');

  const keyToken = new URL(lines[2].match(/URI="([^"]+)"/)[1]).searchParams.get('t');
  const keyData = mediaRelay.verifyToken(keyToken);
  assert.equal(keyData.u, 'https://cdn.example.com/hls/key.key');

  const segToken = new URL(lines[6]).searchParams.get('t');
  const segData = mediaRelay.verifyToken(segToken);
  assert.equal(segData.u, 'https://cdn.example.com/hls/seg0.ts');
  assert.equal(segData.h.Referer, 'https://embed.example.com/');
});

test('toStream: HLS pasa por el relay y MP4 sigue directo por defecto', () => {
  const st = toStream({
    url: HLS, headers: HEADERS, quality: '720p', audio: 'Latino', matchTitle: 'Prueba',
  });
  assert.ok(st.url.startsWith(`${BASE}/relay.m3u8?t=`));
  assert.equal(st.behaviorHints.notWebReady, false);
  assert.equal(st.behaviorHints.proxyHeaders, undefined);
  const data = mediaRelay.verifyToken(new URL(st.url).searchParams.get('t'));
  assert.equal(data.u, HLS);
  assert.equal(data.h.Referer, 'https://embed.example.com/');

  const mp4 = toStream({ url: 'https://cdn.example.com/v.mp4', kind: 'video', quality: '1080p' });
  assert.equal(mp4.url, 'https://cdn.example.com/v.mp4');
  assert.equal(mp4.behaviorHints.notWebReady, false);
});

test('toStream: HYDRA_RELAY_VIDEO=1 y HYDRA_RELAY=0', async () => {
  await withEnv({ HYDRA_RELAY_VIDEO: '1' }, () => {
    const mp4 = toStream({ url: 'https://cdn.example.com/v.mp4', kind: 'video' });
    assert.ok(mp4.url.startsWith(`${BASE}/relay.mp4?t=`));
    const data = mediaRelay.verifyToken(new URL(mp4.url).searchParams.get('t'));
    assert.equal(data.u, 'https://cdn.example.com/v.mp4');
  });
  await withEnv({ HYDRA_RELAY: '0' }, () => {
    assert.equal(mediaRelay.relayEnabled(), false);
    const st = toStream({ url: HLS, headers: HEADERS });
    assert.equal(st.url, HLS, 'sin relay vuelve la URL original');
    assert.equal(st.behaviorHints.notWebReady, true);
    assert.equal(st.behaviorHints.proxyHeaders.request.Referer, 'https://embed.example.com/');
  });
});

test('relay HTTP: manifiesto reescrito, segmento con Range y token inválido', async (t) => {
  const origin = await startServer((req, res) => {
    if (req.url === '/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-VERSION:3\nseg0.ts\n#EXT-X-ENDLIST\n');
      return;
    }
    if (req.url === '/seg0.ts') {
      if (req.headers.range) {
        res.writeHead(206, {
          'Content-Type': 'video/mp2t',
          'Content-Length': '4',
          'Content-Range': 'bytes 0-3/8',
          'Accept-Ranges': 'bytes',
        });
        res.end('SEGM');
      } else {
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': '8' });
        res.end('SEGMENT!');
      }
      return;
    }
    res.writeHead(404);
    res.end('no');
  });
  let relayBase = '';
  const relayServer = await startServer((req, res) => {
    const u = new URL(req.url, relayBase);
    return mediaRelay.handleRelay(req, res, u, { base: relayBase, allowPrivate: true });
  });
  relayBase = `http://127.0.0.1:${relayServer.port}`;
  t.after(() => close(origin.server, relayServer.server));

  const target = `http://127.0.0.1:${origin.port}/master.m3u8`;
  const manifestUrl = mediaRelay.relayUrl(target, { Referer: 'http://origin.test/' }, relayBase, { allowPrivate: true });

  const manifest = await fetch(manifestUrl);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type') || '', /mpegurl|m3u8/i);
  const body = await manifest.text();
  assert.match(body, /#EXTM3U/);
  const segLine = body.split('\n').find((l) => l.includes('/relay.ts?t='));
  assert.ok(segLine, 'el segmento relativo vuelve por el relay');
  assert.equal(mediaRelay.verifyToken(new URL(segLine).searchParams.get('t'), { allowPrivate: true }).u,
    `http://127.0.0.1:${origin.port}/seg0.ts`);

  const seg = await fetch(segLine, { headers: { Range: 'bytes=0-3' } });
  assert.equal(seg.status, 206);
  assert.match(seg.headers.get('content-range') || '', /bytes 0-3\/8/);
  assert.equal(await seg.text(), 'SEGM');

  const bad = await fetch(`${relayBase}/relay.m3u8?t=bad`);
  assert.equal(bad.status, 400);
  const options = await fetch(`${relayBase}/relay.m3u8?t=bad`, { method: 'OPTIONS' });
  assert.equal(options.status, 204);
});

test('toStream: MP4 protegido usa relay aunque HYDRA_RELAY_VIDEO no esté activado', () => {
  const stream = toStream({ url: 'https://cdn.example.com/film.mp4', kind: 'video',
    headers: { Referer: 'https://player.example.com/embed/film', Origin: 'https://player.example.com' } });
  assert.match(stream.url, /\/relay\.mp4\?t=/);
  assert.equal(stream.behaviorHints.notWebReady, false);
});
