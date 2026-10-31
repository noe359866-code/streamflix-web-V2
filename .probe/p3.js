/* Sonda 3: resolver los servidores de vpu, el token de cuevana3 y la descarga de compucalitv. */
'use strict';

const { resolveEmbed } = require('../stremio-kdramahls/lib/resolvers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function get(url, ref, accept) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
        ...(ref ? { Referer: ref } : {}),
      },
      redirect: 'follow',
    });
    return { status: r.status, body: await r.text(), url: r.url };
  } catch (e) {
    return { status: 0, body: `ERR ${e.message}`, url };
  }
}

const brief = (s, n = 240) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const uniq = (a) => [...new Set(a)];

(async () => {
  // ------------------------------------------------------------ vpu servidores
  console.log('== vpu: servidores de Venom ==');
  const d = await get('https://verpeliculasultra.com/estrenos/734-venom.html', 'https://verpeliculasultra.com/');
  const srcs = uniq([...d.body.matchAll(/data-src="(https?:[^"]+)"/g)].map((m) => m[1]));
  console.log('  servidores:', srcs.length, srcs.map((u) => brief(u.replace(/^https?:\/\//, ''), 70)).join(' | '));
  const sw = srcs.find((u) => /streamwish/i.test(u));
  if (sw) {
    const p = await get(sw, 'https://verpeliculasultra.com/');
    console.log(`  streamwish crudo: ${p.status} len=${p.body.length}`, brief(p.body, 400));
  }
  for (const u of srcs.slice(0, 4)) {
    const t0 = Date.now();
    const r = await resolveEmbed(u, { referer: 'https://verpeliculasultra.com/estrenos/734-venom.html' }).catch((e) => ({ err: e.message }));
    console.log(`  resolve ${brief(u.replace(/^https?:\/\//, ''), 45)} -> ${r && r.url ? `${r.quality || '?'} ${brief(r.url, 100)}` : (r && r.err) || 'null'} (${Date.now() - t0}ms)`);
  }

  // ------------------------------------------------------------- cuevana3 token
  console.log('\n== cv3: página del token ==');
  const v = await get('https://cuevana3c.pro/pelicula/spider-man-un-nuevo-dia', 'https://cuevana3c.pro/');
  const tokens = uniq([...v.body.matchAll(/https:\/\/[a-z0-9.-]+\.cuevana3c\.pro\/\?token=[A-Za-z0-9_-]+/g)].map((m) => m[0]));
  console.log('  tokens:', tokens.length);
  if (tokens[0]) {
    const t = await get(tokens[0], 'https://cuevana3c.pro/pelicula/spider-man-un-nuevo-dia');
    const b = t.body || '';
    console.log(`  ${t.status} len=${b.length} final=${brief(t.url, 110)}`);
    console.log('  CUERPO:', brief(b, 2600));
    for (const pat of ['iframe', 'location', 'atob', 'm3u8', 'source', 'file:', 'player', 'embed', 'stream']) {
      const re = new RegExp(pat, 'gi');
      const n = (b.match(re) || []).length;
      if (n) {
        const i = b.search(re);
        console.log(`  ${pat}×${n}:`, brief(b.slice(Math.max(0, i - 100), i + 200), 300));
      }
    }
    const hosts = uniq([...b.matchAll(/https?:\/\/([\w.-]+)\//g)].map((m) => m[1]));
    console.log('  hosts:', hosts.slice(0, 12).join(' | '));
  }

  // ---------------------------------------------------------------- cv3 buscar
  console.log('\n== cv3: buscador ==');
  const home = await get('https://cuevana3c.pro/', 'https://cuevana3c.pro/');
  const form = /<form[^>]{0,200}>[\s\S]{0,400}?<\/form>/i.exec(home.body);
  console.log('  form:', brief(form ? form[0] : 'no', 350));
  const inputs = uniq([...home.body.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0]));
  console.log('  inputs:', inputs.slice(0, 5).map((i) => brief(i, 100)).join(' | '));
  for (const q of ['/?q=venom', '/search/venom', '/resultados/venom', '/peliculas?buscar=venom', '/?s=venom', '/buscar?q=venom&']) {
    const r = await get(`https://cuevana3c.pro${q}`, 'https://cuevana3c.pro/');
    const links = uniq([...r.body.matchAll(/href="\/(?:pelicula|serie)\/[^"]+"/g)].map((m) => m[0])).slice(0, 3);
    console.log(`  ${q} -> ${r.status} len=${r.body.length} ${links.join(' | ')}`);
  }

  // ------------------------------------------------------- compucalitv descarga
  console.log('\n== cctv: enlace de descarga ==');
  const l = await get('https://link.compucalitv.lol/u/OFdvpe', 'https://compucalitv.lol/');
  console.log(`  ${l.status} final=${brief(l.url, 140)} len=${l.body.length}`);
  console.log('  ', brief(l.body, 600));
  const hosts = uniq([...l.body.matchAll(/https?:\/\/([\w.-]+)\//g)].map((m) => m[1]))
    .filter((h) => /(mega|mediafire|1fichier|pixeldrain|drive|dropbox|yandex|torrent)/i.test(h));
  console.log('  hosts de descarga:', hosts.slice(0, 8).join(' | '));
  const iframes = uniq([...l.body.matchAll(/<iframe\b[^>]*>/gi)].map((m) => m[0]));
  iframes.slice(0, 3).forEach((f) => console.log('  iframe:', brief(f, 200)));

  console.log('\nDONE');
})();
