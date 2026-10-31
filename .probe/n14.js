/* Sonda 14: mytsumi (player de animeyt) con Referer y por lector. */
'use strict';

const clip = (s, n = 900) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function raw(url, referer) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Referer: referer || 'https://animeyt.cc/',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
      },
      signal: AbortSignal.timeout(20000),
    });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  }
}

async function viaJina(url) {
  try {
    const r = await fetch(`https://r.jina.ai/${url}`, {
      headers: { 'User-Agent': UA, 'x-return-format': 'html', Accept: '*/*' },
      signal: AbortSignal.timeout(30000),
    });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  }
}

(async () => {
  const ep = 'https://animeyt.cc/107474/anime/one-piece-capitulo-1159/';
  const player = 'https://mytsumi.com/multiplayer/options.php?server=multi&value=wnYOEYsl3A&bg=https%3A%2F%2Fanimeytx.net%2Fwp-content%2Fuploads%2F2026%2F04%2Fhj2489hj458h9045h045h.jpg';

  const direct = await raw(player, ep);
  console.log(`\n## directo con referer -> ${direct.status} len=${String(direct.body).length} ${direct.error || ''}`);
  console.log('  ', clip(direct.body, 600));
  const j = await viaJina(player);
  console.log(`\n## por jina -> ${j.status} len=${String(j.body).length}`);
  console.log('  ', clip(j.body, 1200));
  if (String(j.body).length > 300) {
    const b = String(j.body);
    console.log('  iframes:', uniq((b.match(/<iframe\b[^>]*>/gi) || [])).slice(0, 6).map((x) => clip(x, 240)).join(' | ') || '-');
    console.log('  links:', uniq((b.match(/href=["'][^"']+["']/gi) || [])).slice(0, 12).join(' | ') || '-');
    console.log('  m3u8:', uniq((b.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/gi) || [])).slice(0, 4).join(' | ') || '-');
  }
  // Variante sin options.php
  for (const u of [
    'https://mytsumi.com/multiplayer/?server=multi&value=wnYOEYsl3A',
    'https://mytsumi.com/e/wnYOEYsl3A',
    'https://mytsumi.com/multiplayer/wnYOEYsl3A',
  ]) {
    const r = await raw(u, ep);
    console.log(`\n  ${u} -> ${r.status} len=${String(r.body).length} ${clip(r.body, 200)}`);
  }

  console.log('\nDONE');
})();
