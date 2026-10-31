/* Cuarto diagnóstico: clave de Byse (pelisforte) y todas las pestañas de CineHDPlus. */
'use strict';

const crypto = require('node:crypto');
const { getPage } = require('../stremio-kdramahls/lib/http');
const { resolveEmbed } = require('../stremio-kdramahls/lib/resolvers');
const pelis = require('../stremio-kdramahls/lib/pelis');

const brief = (s, n = 320) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const b64u = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');

(async () => {
  console.log('== byse playback ==');
  const url = 'https://byseraguci.com/api/videos/tse927kxyjui/';
  const r = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'application/json',
      Referer: 'https://byseraguci.com/e/tse927kxyjui/AFSDUM-18LA_2.mp4',
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  const j = await r.json().catch(() => null);
  console.log('  status', r.status, 'claves', j ? Object.keys(j).join(',') : '-');
  const pb = j && j.playback;
  if (pb) {
    console.log('  playback claves:', Object.keys(pb).join(','));
    console.log('  playback:', brief(JSON.stringify({ ...pb, payload: `${String(pb.payload).slice(0, 40)}…` }), 500));
    const iv = b64u(pb.iv);
    const payload = b64u(pb.payload);
    console.log('  iv bytes', iv.length, 'payload bytes', payload.length);
    const keyCandidates = [];
    if (pb.key) keyCandidates.push(['key', b64u(pb.key)]);
    if (Array.isArray(pb.key_parts)) keyCandidates.push(['key_parts', Buffer.concat(pb.key_parts.map(b64u))]);
    for (const [name, key] of keyCandidates) {
      console.log(`  intento ${name}: ${key.length} bytes`);
      try {
        const tag = payload.subarray(payload.length - 16);
        const ct = payload.subarray(0, payload.length - 16);
        const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
        d.setAuthTag(tag);
        const pt = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
        console.log('  ✅', brief(pt, 400));
      } catch (e) {
        console.log('  ✗', e.message);
      }
    }
  }
  // el id de la ficha nueva (n1mwq.org) también sirve?
  const frame = 'https://n1mwq.org/9b0w/tse927kxyjui';
  const pb2 = await fetch(`${frame.replace(/\/[^/]+$/, '')}/api/videos/tse927kxyjui/embed/playback`, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Referer: frame, 'X-Embed-Parent': 'https://byseraguci.com/e/tse927kxyjui/AFSDUM-18LA_2.mp4' },
  }).then((x) => x.status).catch((e) => e.message);
  console.log('  frame playback status:', pb2);

  console.log('\n== cinehdplus: todas las pestañas ==');
  const ch = pelis.siteOf('ch');
  const b = 'https://cinehdplus.org';
  const page = await getPage(`${b}/pelicula-280804/animales/`, { referer: `${b}/`, timeoutMs: 20000 });
  const servers = pelis.chParseServers(page.body, b);
  console.log('  pestañas:', servers.length, servers.map((s) => s.server).join(','));
  for (const s of servers.slice(0, 6)) {
    try {
      const r1 = await getPage(s.url, { referer: `${b}/pelicula-280804/animales/`, timeoutMs: 12000 });
      const g = /(?:src|href)="([^"]*goto\.php\?h=[^"]+)"/i.exec(r1.body || '');
      if (!g) {
        console.log(`  ${s.server}: sin goto`);
        continue;
      }
      const gotoUrl = new URL(g[1], 'https://api.cinehdplus.org/ir/').toString();
      const r2 = await getPage(gotoUrl, { referer: s.url, timeoutMs: 12000 });
      const action = /<form[^>]*action="([^"]+)"/i.exec(r2.body || '');
      const field = /name="url"\s+value="([^"]+)"/i.exec(r2.body || '');
      if (!action || !field) {
        console.log(`  ${s.server}: sin formulario`);
        continue;
      }
      const rd = await fetch(new URL(action[1], 'https://api.cinehdplus.org/ir/').toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0', Referer: gotoUrl },
        body: new URLSearchParams({ url: field[1] }).toString(),
        redirect: 'manual',
      });
      const loc = rd.headers.get('location') || '';
      const go = loc.startsWith('http') ? loc : `https://api.cinehdplus.org/ir/${loc.replace(/^\//, '')}`;
      const r4 = await getPage(go, { referer: gotoUrl, timeoutMs: 12000 });
      const a2 = /<form[^>]*action="([^"]+)"/i.exec(r4.body || '');
      const f2 = /name="url"\s+value="([^"]+)"/i.exec(r4.body || '');
      if (!a2 || !f2) {
        console.log(`  ${s.server}: sin segundo formulario`);
        continue;
      }
      const rr = await fetch(new URL(a2[1], 'https://api.cinehdplus.org/ir/').toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0', Referer: go },
        body: new URLSearchParams({ url: f2[1], dl: '0' }).toString(),
        redirect: 'manual',
      });
      const body = await rr.text();
      const vid = /name="vid"\s+value="([^"]+)"/.exec(body);
      const target = vid ? pelis.chDecodeTarget(vid[1]) : (rr.headers.get('location') || '');
      console.log(`  ${s.server}: ${rr.status} → ${brief(target, 120)}`);
      if (target) {
        const res = await resolveEmbed(target, { referer: go }).catch(() => null);
        console.log(`     resolve: ${res ? `${res.quality} ${brief(res.url, 110)}` : 'null'}`);
      }
    } catch (e) {
      console.log(`  ${s.server}: ERR ${e.message}`);
    }
  }

  console.log('\nDONE');
})();
