/* Sonda 1: verpeliculasultra.com, compucalitv.lol y cuevana3c.pro. */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function get(url, ref) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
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

const brief = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const uniq = (a) => [...new Set(a)];

function dump(label, p, opts = {}) {
  const b = p.body || '';
  console.log(`\n### ${label}\n  ${p.status} len=${b.length} final=${brief(p.url, 90)}`);
  if (p.status !== 200) {
    console.log('  ', brief(b, 260));
    return;
  }
  const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(b) || [])[1];
  console.log('  title:', brief(title, 110));

  if (opts.links) {
    const links = uniq([...b.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]))
      .filter((u) => opts.links.test(u));
    console.log(`  enlaces (${links.length}):`, links.slice(0, 6).map((u) => brief(u.replace(/^https?:\/\/[^/]+/, ''), 70)).join(' | '));
  }

  const frames = uniq([...b.matchAll(/<iframe\b[^>]*>/gi)].map((m) => m[0]));
  frames.slice(0, 5).forEach((f) => console.log('  iframe:', brief(f, 220)));

  for (const pat of [/data-(?:src|url|player|video|embed|link|server)="([^"]{4,300})"/gi]) {
    const vals = uniq([...b.matchAll(pat)].map((m) => m[1]));
    if (vals.length) console.log('  data-*:', vals.slice(0, 6).map((v) => brief(v, 150)).join(' | '));
  }

  const hosts = uniq([...b.matchAll(/https?:\/\/([\w.-]+)\//g)].map((m) => m[1]))
    .filter((h) => /(filemoon|voe|ok\.ru|streamtape|fembed|vimeos|goodstream|dood|mp4|streamwish|vidhide|byse|mixdrop|veev|waaw|netu|player|embed|cloud)/i.test(h));
  console.log('  hosts raros:', hosts.slice(0, 10).join(' | '));

  const m3u8 = uniq([...b.matchAll(/https?:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/g)].map((m) => m[0]));
  console.log('  m3u8:', m3u8.length ? m3u8.slice(0, 3).map((u) => brief(u, 120)) : 'no');

  if (opts.spa) {
    const scripts = uniq([...b.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]));
    console.log('  scripts:', scripts.slice(0, 5).map((s) => brief(s, 90)).join(' | '));
    console.log('  next/nuxt:', /__NEXT_DATA__/.test(b), /__NUXT__/.test(b), 'app-json:', /<script id="__NEXT_DATA__"/.test(b));
    const apis = uniq([...b.matchAll(/["'`](\/api\/[^"'`]{2,90})["'`]/g)].map((m) => m[1]));
    console.log('  /api/:', apis.slice(0, 8).join(' | '));
    const inline = [...b.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]{40,20000}?)<\/script>/gi)].map((m) => m[1]);
    const big = inline.sort((a, c) => c.length - a.length)[0] || '';
    console.log('  inline mayor:', brief(big, 600));
  }
}

(async () => {
  // -------------------------------------------------- verpeliculasultra (DLE)
  console.log('== verpeliculasultra ==');
  const VPU = 'https://verpeliculasultra.com';
  const s1 = await get(`${VPU}/index.php?do=search&subaction=search&story=venom`, `${VPU}/`);
  dump('search index.php?do=search', s1, { links: /\/\d+-[a-z0-9-]+\.html$/i });
  const s2 = await get(`${VPU}/?do=search&subaction=search&story=venom`, `${VPU}/`);
  dump('search ?do=search', s2, { links: /\/\d+-[a-z0-9-]+\.html$/i });
  const d1 = await get(`${VPU}/estrenos/734-venom.html`, `${VPU}/`);
  dump('ficha Venom', d1);

  // ------------------------------------------------------------ compucalitv
  console.log('\n== compucalitv ==');
  const CC = 'https://compucalitv.lol';
  const c1 = await get(`${CC}/?s=venom`, `${CC}/`);
  dump('search ?s=', c1, { links: /\/peliculas\// });
  const c2 = await get(`${CC}/peliculas/street-fighter-2026-hdts-1080p-latino-digital/`, `${CC}/`);
  dump('ficha Street Fighter', c2);

  // --------------------------------------------------------------- cuevana3
  console.log('\n== cuevana3c ==');
  const CV = 'https://cuevana3c.pro';
  const v1 = await get(`${CV}/pelicula/spider-man-un-nuevo-dia`, `${CV}/`);
  dump('ficha Spider-Man', v1, { spa: true });
  const v2 = await get(`${CV}/buscar?q=venom`, `${CV}/`);
  dump('buscar?q=', v2, { spa: true, links: /\/(pelicula|serie)\// });
  const v3 = await get(`${CV}/?s=venom`, `${CV}/`);
  dump('?s=', v3, { links: /\/(pelicula|serie)\// });

  console.log('\nDONE');
})();
