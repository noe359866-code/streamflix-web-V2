/* Quinto diagnóstico: derivación de la clave de Byse (AES-256-GCM). */
'use strict';

const crypto = require('node:crypto');

const brief = (s, n = 260) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const b64u = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function tryDecrypt(label, key, iv, payload) {
  try {
    const tag = payload.subarray(payload.length - 16);
    const ct = payload.subarray(0, payload.length - 16);
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    const pt = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    let pretty = pt;
    try { pretty = JSON.stringify(JSON.parse(pt)); } catch (_) {}
    console.log(`  ✅ ${label}: ${brief(pretty, 420)}`);
    return true;
  } catch (e) {
    console.log(`  ✗ ${label}: ${e.message}`);
    return false;
  }
}

(async () => {
  const referer = 'https://byseraguci.com/e/tse927kxyjui/AFSDUM-18LA_2.mp4';
  const res = await fetch('https://byseraguci.com/api/videos/tse927kxyjui/', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'application/json', Referer: referer, 'X-Requested-With': 'XMLHttpRequest',
    },
  });
  const j = await res.json();
  const pb = j.playback;
  console.log('version:', pb.version, 'expires:', pb.expires_at, 'parts:', pb.key_parts.length);
  const lens = [...new Set(pb.key_parts.map((p) => b64u(p).length))];
  console.log('longitudes de parte:', lens.join(','));
  const parts = pb.key_parts.map(b64u);
  const concat = Buffer.concat(parts);
  const iv = b64u(pb.iv);
  const payload = b64u(pb.payload);
  console.log('concat bytes', concat.length, 'iv', iv.length, 'payload', payload.length);
  tryDecrypt('sha256(concat)', crypto.createHash('sha256').update(concat).digest(), iv, payload);
  tryDecrypt('sha256(concat hex str)', crypto.createHash('sha256').update(concat.toString('hex')).digest(), iv, payload);
  tryDecrypt('sha256(join b64)', crypto.createHash('sha256').update(pb.key_parts.join('')).digest(), iv, payload);
  tryDecrypt('concat[0:32]', concat.subarray(0, 32), iv, payload);
  tryDecrypt('concat[-32:]', concat.subarray(concat.length - 32), iv, payload);
  tryDecrypt('md5(concat)x2', Buffer.concat([
    crypto.createHash('md5').update(concat).digest(),
    crypto.createHash('md5').update(concat).digest(),
  ]), iv, payload);
  tryDecrypt('sha256(parts[0..2])', crypto.createHash('sha256').update(Buffer.concat(parts.slice(0, 2))).digest(), iv, payload);

  // Mismo JSON con la ficha nueva (frame).
  const frame = 'https://n1mwq.org/9b0w/tse927kxyjui';
  const r2 = await fetch('https://n1mwq.org/9b0w/api/videos/tse927kxyjui/embed/playback', {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Referer: frame, 'X-Embed-Parent': referer },
  });
  const t2 = await r2.text();
  console.log('\nframe playback:', r2.status, brief(t2, 220));
  try {
    const j2 = JSON.parse(t2);
    const p2 = j2.playback || j2.data?.playback;
    if (p2) {
      console.log('  frame parts:', p2.key_parts ? p2.key_parts.length : 'none', 'iv:', p2.iv);
      const iv2 = b64u(p2.iv);
      const pay2 = b64u(p2.payload);
      const parts2 = (p2.key_parts || []).map(b64u);
      const c2 = Buffer.concat(parts2);
      tryDecrypt('frame sha256(concat)', crypto.createHash('sha256').update(c2).digest(), iv2, pay2);
    }
  } catch (e) {
    console.log('  frame JSON ERR', e.message);
  }

  console.log('\nDONE');
})();
