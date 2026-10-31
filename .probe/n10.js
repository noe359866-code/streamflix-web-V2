/* Sonda 10: siguiente salto de utelevision y API de animeyt por otros readers. */
'use strict';

const { getPageFallback } = require('../stremio-kdramahls/lib/http');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const clip = (s, n = 700) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];

async function page(url, opts = {}) {
  try {
    const p = await getPageFallback(url, { timeoutMs: opts.timeout || 22000 });
    return { ...p, ok: true };
  } catch (e) {
    return { url, body: '', status: 0, ok: false, error: e.message };
  }
}

async function viaReader(url) {
  const out = [];
  for (const tpl of [
    `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
    `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
    `https://r.jina.ai/${url}`,
  ]) {
    try {
      const r = await fetch(tpl, {
        headers: { 'User-Agent': UA, Accept: '*/*', 'x-return-format': 'html' },
        signal: AbortSignal.timeout(25000),
      });
      out.push({ tpl: tpl.slice(0, 45), status: r.status, body: await r.text() });
    } catch (e) {
      out.push({ tpl: tpl.slice(0, 45), status: 0, body: '', error: e.message });
    }
  }
  return out;
}

(async () => {
  console.log(`\n${'='.repeat(72)}\n## utelevision: segundo salto`);
  for (const u of [
    'https://vidsrc.me/vs_src.php?type=movie&id=tt0113243',
    'https://vidsrc.buzz/embed/movie/10428',
  ]) {
    const r = await page(u);
    const b = String(r.body);
    console.log(`\n  ${u} -> ${r.status} len=${b.length} ${r.ok ? '' : r.error}`);
    console.log('   body:', clip(b, 600));
    console.log('   iframes:', uniq((b.match(/<iframe\b[^>]*>/gi) || [])).slice(0, 3).map((x) => clip(x, 240)).join(' | ') || '-');
    console.log('   m3u8:', uniq((b.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/gi) || [])).slice(0, 3).join(' | ') || '-');
    console.log('   hosts:', uniq((b.match(/https?:\/\/[a-z0-9.-]+/gi) || [])).filter((x) => !/google|gstatic|cloudflare|w3\.org|github/i.test(x)).slice(0, 10).join(' | '));
  }

  console.log(`\n${'='.repeat(72)}\n## animeyt por readers`);
  const api = 'https://animeyt.cc/wp-json/aniyt/v1/catalog/search?q=naruto';
  for (const r of await viaReader(api)) {
    const b = String(r.body);
    console.log(`\n  ${r.tpl} -> ${r.status} len=${b.length} ${r.error || ''}`);
    console.log('   ', clip(b, 600));
    if (b.trim().startsWith('{') || b.trim().startsWith('[')) {
      try {
        const j = JSON.parse(b);
        console.log('   json keys:', Object.keys(j).slice(0, 8).join(','), '| items:', Array.isArray(j) ? j.length : (j.data ? 'data' : '?'));
      } catch (e) {
        console.log('   json inválido:', e.message);
      }
    }
  }

  console.log('\nDONE');
})();
