/* Séptimo diagnóstico: cómo obtiene el m3u8 el player de VOE (mirror nuevo). */
'use strict';

const brief = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function get(url, ref, extra) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: '*/*',
        Referer: ref || url,
        'Accept-Language': 'es-ES,es;q=0.9',
        ...(extra || {}),
      },
    });
    return { status: r.status, body: await r.text(), url: r.url };
  } catch (e) {
    return { status: 0, body: `ERR ${e.message}`, url };
  }
}

(async () => {
  const voe = 'https://voe.sx/e/svuuza1e9vsm';
  const p0 = await get(voe, 'https://api.cinehdplus.org/');
  const mirror = (/window\.location\.href\s*=\s*['"]([^'"]+)['"]/i.exec(p0.body || []) || [])[1] || '';
  console.log('== mirror ==', mirror);
  const page = await get(mirror, voe);
  const body = page.body || '';

  const inline = [...body.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]{20,40000}?)<\/script>/gi)]
    .map((m) => m[1]);
  console.log('  inline scripts:', inline.length, inline.map((s) => s.length).join(','));
  const big = inline.sort((a, b) => b.length - a.length)[0] || '';
  console.log('  mayor inline:', brief(big, 1400));

  const js = [...new Set([...body.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((m) => m[1]))]
    .filter((u) => !/ads-twitter|googleapis|cloudflare|jquery|polyfill|html5shiv/.test(u));
  console.log('  js propios:', js.join(' | '));
  for (const src of js.slice(0, 3)) {
    const u = src.startsWith('http') ? src : new URL(src, mirror).toString();
    const b = await get(u, mirror);
    const t = b.body || '';
    console.log(`\n  -- ${u} (${b.status}, ${t.length} bytes)`);
    for (const pat of [/https?:\/\/[^"'` ]+\.m3u8[^"'` ]*/g, /["'`](\/api\/[^"'`]{2,80})["'`]/g, /(hlsUrl|playlist|sources|master)[^,;]{0,60}/g]) {
      const hits = [...new Set([...t.matchAll(pat)].map((m) => m[1] || m[0]))].slice(0, 6);
      if (hits.length) console.log('     ', pat.source.slice(0, 24), '→', hits.map((h) => brief(h, 90)).join(' || '));
    }
    const idx = t.search(/m3u8|hls_url|hlsUrl/);
    if (idx > 0) console.log('     ctx:', brief(t.slice(Math.max(0, idx - 220), idx + 260), 480));
  }

  // Prueba de un endpoint típico de VOE antiguo y del nuevo
  for (const u of [`${mirror}?v=1`, `${mirror.replace(/\/e\//, '/api/source/')}`]) {
    const r = await get(u, mirror, { Accept: 'application/json' });
    console.log(`\n  ${u} -> ${r.status} ${brief(r.body, 220)}`);
  }

  console.log('\nDONE');
})();
