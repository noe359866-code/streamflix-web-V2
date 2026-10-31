'use strict';

/** Diagnóstico 4: POST /api/stream de vidara, POST playback de byseraguci y abyss. */

const fs = require('fs');
const { getPage, postJson, postForm } = require('../stremio-kdramahls/lib/http');
const { tryUnpack } = require('../stremio-kdramahls/lib/resolvers');

const out = [];
const clip = (s, n = 500) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

function hits(s) {
  return {
    m3u8: (String(s).match(/https?:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/g) || []).slice(0, 4),
    mp4: (String(s).match(/https?:\/\/[^"'\\\s]+\.mp4[^"'\\\s]*/g) || []).slice(0, 4),
  };
}

(async () => {
  // ---------- vidara ----------
  const vurl = 'https://vidara.so/e/if12iyKLfAjFy';
  const page = await getPage(vurl, { referer: 'https://infinityanime.net/', timeoutMs: 20000 }).catch((e) => ({ err: e }));
  out.push({ name: 'VIDARA page', status: page.status, len: page.body ? page.body.length : 0, err: page.err && page.err.message });

  const bodies = [
    { filecode: 'if12iyKLfAjFy', device: 'desktop', codecs: {} },
    { filecode: 'if12iyKLfAjFy', device: 'desktop' },
    { filecode: 'if12iyKLfAjFy' },
  ];
  for (const body of bodies) {
    const r = await postJson('https://vidara.so/api/stream', body, {
      referer: vurl, timeoutMs: 20000, headers: { Origin: 'https://vidara.so' },
    }).catch((e) => ({ status: 0, text: e.message }));
    out.push({
      name: `VIDARA POST /api/stream ${JSON.stringify(Object.keys(body))}`,
      status: r.status,
      json: r.json ? Object.keys(r.json) : null,
      text: clip(r.text, 700),
      ...hits(r.text),
    });
    if (r.json && r.json.sources) break;
  }
  const mirror = 'https://g8w90qhngo.com';
  const r2 = await postJson(`${mirror}/api/stream`, { filecode: 'if12iyKLfAjFy', device: 'desktop', codecs: {} }, {
    referer: `${mirror}/e/if12iyKLfAjFy`, timeoutMs: 20000,
  }).catch((e) => ({ status: 0, text: e.message }));
  out.push({ name: 'VIDARA MIRROR POST', status: r2.status, text: clip(r2.text, 700), ...hits(r2.text) });

  // ---------- byseraguci ----------
  const byse = 'https://byseraguci.com';
  const id = 'iwyc8pami63f';
  const b1 = await postJson(`${byse}/api/videos/${id}/embed/playback`, {}, {
    referer: `${byse}/e/${id}`, timeoutMs: 20000,
    headers: { 'X-Embed-Parent': `${byse}/e/${id}`, 'X-Requested-With': 'XMLHttpRequest', Origin: byse },
  }).catch((e) => ({ status: 0, text: e.message }));
  out.push({ name: 'BYSE POST embed/playback', status: b1.status, text: clip(b1.text, 900), ...hits(b1.text) });

  const b2 = await postJson(`${byse}/api/videos/${id}/playback`, {}, {
    referer: `${byse}/e/${id}`, timeoutMs: 20000,
    headers: { 'X-Requested-With': 'XMLHttpRequest', Origin: byse },
  }).catch((e) => ({ status: 0, text: e.message }));
  out.push({ name: 'BYSE POST playback', status: b2.status, text: clip(b2.text, 900), ...hits(b2.text) });

  const b3 = await postForm(`${byse}/api/videos/${id}/embed/playback`, {}, {
    referer: `${byse}/e/${id}`, timeoutMs: 20000,
    headers: { 'X-Embed-Parent': `${byse}/e/${id}` },
  }).catch((e) => ({ status: 0, text: e.message }));
  out.push({ name: 'BYSE POST form playback', status: b3.status, text: clip(b3.text, 900), ...hits(b3.text) });

  // pistas del frontend
  const fe = await getPage(`${byse}/e/${id}`, { referer: 'https://infinityanime.net/', timeoutMs: 20000 }).catch(() => null);
  if (fe) {
    out.push({
      name: 'BYSE frontend',
      scripts: (fe.body.match(/src="([^"]+\.js[^"]*)"/g) || []).slice(0, 6),
      apiHints: [...new Set(fe.body.match(/\/api\/[a-z0-9/_-]{2,60}/gi) || [])].slice(0, 10),
      first: clip(fe.body, 300),
    });
  }

  // ---------- abyss ----------
  const ab = await getPage('https://play.abyssplayer.com/OHoKjKvSU', { referer: 'https://infinityanime.net/', timeoutMs: 20000 }).catch(() => null);
  if (ab) {
    const unpacked = tryUnpack(ab.body) || '';
    out.push({
      name: 'ABYSS',
      len: ab.body.length,
      ...hits(ab.body),
      unpacked: { len: unpacked.length, ...hits(unpacked) },
      scripts: (ab.body.match(/<script[^>]*>/gi) || []).slice(0, 6),
      vars: (ab.body.match(/var\s+\w+\s*=\s*[^;]{0,120}/g) || []).slice(0, 8),
      first: clip(ab.body, 600),
    });
  }

  fs.writeFileSync(process.argv[2] || '/tmp/live4.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/live4.json', JSON.stringify({ fatal: e.message, out }, null, 1));
});
