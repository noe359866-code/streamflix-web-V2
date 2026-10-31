/* Sonda 16: contenedor de mytsumi (animeyt). */
'use strict';

const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const clip = (s, n = 2600) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function jina(url) {
  const r = await fetch(`https://r.jina.ai/${url}`, {
    headers: { 'User-Agent': UA, 'x-return-format': 'html', Accept: '*/*' },
    signal: AbortSignal.timeout(35000),
  });
  return { status: r.status, body: await r.text() };
}

async function raw(url, referer) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: referer || '', Accept: '*/*' },
      signal: AbortSignal.timeout(20000),
    });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  }
}

(async () => {
  const cont = 'https://mytsumi.com/multiplayer/contenedor.php?id=wnYOEYsl3A';
  const j = await jina(cont);
  const b = String(j.body);
  console.log(`## jina contenedor -> ${j.status} len=${b.length}`);
  console.log('  head:', clip(b, 500));
  console.log('  m3u8:', uniq((b.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/gi) || [])).slice(0, 4).join(' | ') || '-');
  console.log('  iframes:', uniq((b.match(/<iframe\b[^>]*>/gi) || [])).slice(0, 4).map((x) => clip(x, 240)).join(' | ') || '-');
  const scripts = [...b.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim()).filter(Boolean);
  console.log('  scripts:', scripts.length);
  for (const s of scripts.slice(0, 4)) console.log('   ---', clip(s, 1500));

  const d = await raw(cont, 'https://mytsumi.com/');
  console.log(`\n## directo -> ${d.status} len=${String(d.body).length} ${d.error || ''}`);
  if (d.status === 200) {
    const db = String(d.body);
    console.log('  m3u8:', uniq((db.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/gi) || [])).slice(0, 4).join(' | ') || '-');
    const sc = [...db.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim()).filter(Boolean);
    for (const s of sc.slice(0, 3)) console.log('   ---', clip(s, 1200));
  }

  const urls = uniq((b.match(/https?:\/\/[^"'\s<>]+/gi) || []))
    .filter((u) => /player|embed|\/e\/|\/v\/|hls|stream/i.test(u) && !/cloudflare|google|gstatic|jina/i.test(u));
  console.log('\n  candidatos:', urls.slice(0, 6).join(' | ') || '-');
  if (urls.length) {
    const out = await resolveEmbedList(urls.slice(0, 5).map((url) => ({ url })), { referer: cont, probe: true, budgetMs: 26000 });
    console.log('  resolve: HLS', out.length, out.slice(0, 3).map((x) => `${x.quality} ${clip(x.url, 90)}`).join(' | '));
  }

  console.log('\nDONE');
})();
