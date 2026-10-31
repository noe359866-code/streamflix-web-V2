/* Sonda 9: enlaces de episodios de animeyt y embeds anidados de utelevision. */
'use strict';

const { getPageFallback } = require('../stremio-kdramahls/lib/http');

const clip = (s, n = 500) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];

async function page(url, opts = {}) {
  try {
    const p = await getPageFallback(url, { timeoutMs: opts.timeout || 25000 });
    return { ...p, ok: true };
  } catch (e) {
    return { url, body: '', status: 0, ok: false, error: e.message };
  }
}

function around(html, needle, before = 150, after = 500, max = 3) {
  const s = String(html);
  const out = [];
  let i = -1;
  while (out.length < max && (i = s.indexOf(needle, i + 1)) >= 0) out.push(clip(s.slice(Math.max(0, i - before), i + after), before + after));
  return out;
}

(async () => {
  console.log(`\n${'='.repeat(72)}\n## animeyt ficha`);
  const f = await page('https://animeyt.cc/tv/naruto/');
  const h = String(f.body);
  console.log('  ficha', f.status, f.ok ? '' : f.error, 'via', f.via || 'directo', 'len', h.length);
  if (h.length) {
    const links = [...h.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)]
      .map((m) => ({ href: m[1], text: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }))
      .filter((x) => /naruto|episod|cap[ií]tulo|\b\d{1,3}\b|\/ver\//i.test(`${x.href} ${x.text}`));
    for (const l of links.slice(0, 30)) console.log(`   ${clip(l.text, 40)} -> ${clip(l.href, 100)}`);
    console.log('\n   eps data:', uniq((h.match(/data-[a-z-]*ep[a-z-]*=["'][^"']+["']/gi) || [])).slice(0, 10).join(' | ') || '-');
    console.log('   capitulos ctx:', around(h, 'Episodios', 100, 700, 2).join(' || ') || '-');
    console.log('   ver ctx:', around(h, '/ver/', 120, 220, 3).join(' || ') || '-');
  }
  console.log('\n  rutas alternativas:');
  for (const u of [
    'https://animeyt.cc/ver/naruto-1x1/',
    'https://animeyt.cc/tv/naruto/1x1/',
    'https://animeyt.cc/tv/naruto-1x1/',
  ]) {
    const r = await page(u);
    console.log(`   ${u} -> ${r.status} len=${String(r.body).length} ${String(r.body).includes('404') ? '(404?)' : ''}`);
  }
  const types = await page('https://animeyt.cc/wp-json/wp/v2/types');
  console.log('\n  wp/v2/types', types.status, clip(types.body, 800));

  console.log(`\n${'='.repeat(72)}\n## utelevision embeds anidados`);
  for (const u of [
    'https://www.2embed.cc/embed/tt0113243',
    'https://embed.smashystream.com/playere.php?imdb=tt0113243',
    'https://vidsrc.me/embed/tt0113243/',
  ]) {
    const r = await page(u, { timeout: 20000 });
    const b = String(r.body);
    console.log(`\n  ${u} -> ${r.status} len=${b.length}`);
    console.log('   iframes:', uniq((b.match(/<iframe\b[^>]*>/gi) || [])).slice(0, 4).map((x) => clip(x, 220)).join(' | ') || '-');
    console.log('   hosts:', uniq((b.match(/https?:\/\/[a-z0-9.-]+/gi) || [])).filter((x) => !/google|gstatic|jsdelivr|cloudflare|fonts|w3\.org/i.test(x)).slice(0, 12).join(' | '));
    console.log('   datos:', clip((b.match(/(?:src|file|source|url)\s*[:=]\s*["'][^"']{10,160}["']/gi) || []).slice(0, 5).join(' | '), 500) || '-');
  }

  console.log('\nDONE');
})();
