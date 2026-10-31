/* Sonda 2: detalles de servidores y buscadores. */
'use strict';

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

const brief = (s, n = 220) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const uniq = (a) => [...new Set(a)];
const bool = (v) => (v ? 'sí' : 'no');

function anchors(b, re, limit = 8) {
  const out = [];
  const rx = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,300}?)<\/a>/gi;
  let m;
  while ((m = rx.exec(b)) && out.length < limit) {
    if (!re.test(m[1])) continue;
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    out.push(`${brief(text, 60)} → ${brief(m[1].replace(/^https?:\/\/[^/]+/, ''), 60)}`);
  }
  return out;
}

(async () => {
  // --------------------------------------------------------- verpeliculasultra
  console.log('== vpu: buscador ==');
  for (const q of ['venom', 'animales', 'avatar']) {
    const r = await get(`https://verpeliculasultra.com/index.php?do=search&subaction=search&story=${encodeURIComponent(q)}`, 'https://verpeliculasultra.com/');
    const items = anchors(r.body, /\/\d+-[a-z0-9-]+\.html$/i, 6);
    console.log(`  "${q}" -> ${r.status} ${items.join('  ||  ')}`);
  }

  console.log('\n== vpu: pestañas de la ficha ==');
  const d = await get('https://verpeliculasultra.com/estrenos/734-venom.html', 'https://verpeliculasultra.com/');
  const b = d.body || '';
  const tabBlock = /<ul[^>]*id=["']ts[^"']*["'][\s\S]{0,4000}?<\/ul>/i.exec(b);
  console.log('  bloque tabs:', bool(tabBlock), brief(tabBlock ? tabBlock[0] : '', 900));
  const attrs = uniq([...b.matchAll(/data-(u|src|server|id|title)="([^"]{4,400})"/gi)].map((m) => `${m[1]}=${brief(m[2], 130)}`));
  attrs.slice(0, 12).forEach((a) => console.log('  attr:', a));
  const js = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]{100,40000}?)<\/script>/gi;
  let m;
  let n = 0;
  while ((m = js.exec(b)) && n < 3) {
    if (!/data\(|atob|iframe|ts1/i.test(m[1])) continue;
    n += 1;
    console.log(`  js #${n}:`, brief(m[1], 1200));
  }
  // resolución real de un streamwish
  const sw = (/https:\/\/streamwish\.to\/e\/[a-z0-9]+/i.exec(b) || [])[0];
  console.log('  streamwish:', sw);
  if (sw) {
    const s = await get(sw, 'https://verpeliculasultra.com/');
    console.log(`   -> ${s.status} len=${s.body.length} m3u8=${(s.body.match(/\.m3u8/g) || []).length} packed=${/eval\(function\(p,a,c,k,e,d\)/.test(s.body)}`);
  }

  // ---------------------------------------------------------------- compucalitv
  console.log('\n== cctv: enlaces de descarga/reproductor ==');
  const c = await get('https://compucalitv.lol/peliculas/street-fighter-2026-hdts-1080p-latino-digital/', 'https://compucalitv.lol/');
  const cb = c.body || '';
  for (const pat of ['mega.nz', 'mediafire', '1fichier', 'pixeldrain', 'drive.google', 'ok.ru', 'streamtape', 'filemoon', 'player', 'reproductor', 'iframe', '\\.mp4', '\\.m3u8', 'descargar', 'download']) {
    const re = new RegExp(pat, 'gi');
    const hits = (cb.match(re) || []).length;
    if (hits) {
      const idx = cb.search(re);
      console.log(`  ${pat}: ${hits} → ${brief(cb.slice(Math.max(0, idx - 120), idx + 180), 300)}`);
    }
  }
  const links = uniq([...cb.matchAll(/href="([^"]+)"/g)].map((m) => m[1]))
    .filter((u) => /(mega|mediafire|1fichier|pixeldrain|drive\.google|streamtape|filemoon|ok\.ru|player|embed|ver-online)/i.test(u));
  console.log('  enlaces útiles:', links.slice(0, 8).map((u) => brief(u, 130)).join(' | '));

  // ------------------------------------------------------------------ cuevana3
  console.log('\n== cv3: ficha y token ==');
  const v = await get('https://cuevana3c.pro/pelicula/spider-man-un-nuevo-dia', 'https://cuevana3c.pro/');
  const vb = v.body || '';
  const tokens = uniq([...vb.matchAll(/https:\/\/tungtungsahur\.cuevana3c\.pro\/\?token=[A-Za-z0-9_-]+/g)].map((m) => m[0]));
  console.log('  tokens:', tokens.length, tokens.slice(0, 2).map((u) => brief(u, 90)).join(' | '));
  const ctx = /tungtungsahur/.exec(vb);
  console.log('  ctx token:', brief(vb.slice(Math.max(0, (ctx ? ctx.index : 0) - 500), (ctx ? ctx.index : 0) + 300), 800));
  if (tokens[0]) {
    const t = await get(tokens[0], 'https://cuevana3c.pro/pelicula/spider-man-un-nuevo-dia');
    console.log(`  token -> ${t.status} len=${t.body.length} final=${brief(t.url, 120)}`);
    console.log('  ', brief(t.body, 500));
    const fr = uniq([...t.body.matchAll(/<iframe\b[^>]*>/gi)].map((x) => x[0]));
    fr.slice(0, 3).forEach((f) => console.log('   iframe:', brief(f, 200)));
    const m3 = uniq([...t.body.matchAll(/https?:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/g)].map((x) => x[0]));
    console.log('   m3u8:', m3.slice(0, 2));
  }
  const form = /<form[^>]*>[\s\S]{0,300}?<\/form>/i.exec(vb);
  console.log('  form búsqueda:', brief(form ? form[0] : '', 300));
  for (const q of ['/search?q=venom', '/resultados?q=venom', '/buscar/venom', '/peliculas?q=venom']) {
    const r = await get(`https://cuevana3c.pro${q}`, 'https://cuevana3c.pro/');
    const items = anchors(r.body, /\/(pelicula|serie)\//, 3);
    console.log(`  ${q} -> ${r.status} ${items.join(' || ')}`);
  }

  console.log('\nDONE');
})();
