/* Sonda 12: reproductor y episodios de animeyt. */
'use strict';

const clip = (s, n = 700) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function viaJina(url) {
  try {
    const r = await fetch(`https://r.jina.ai/${url}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'x-return-format': 'html',
        Accept: '*/*',
      },
      signal: AbortSignal.timeout(30000),
    });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  }
}

const strip = (html) => String(html || '').replace(/^[\s\S]*?<pre[^>]*>/i, '').replace(/<\/pre>[\s\S]*$/i, '');

function around(html, needle, before = 150, after = 450, max = 3) {
  const s = String(html);
  const out = [];
  let i = -1;
  while (out.length < max && (i = s.indexOf(needle, i + 1)) >= 0) out.push(clip(s.slice(Math.max(0, i - before), i + after), before + after));
  return out;
}

(async () => {
  console.log(`\n${'='.repeat(72)}\n## animeyt rutas completas`);
  const r = await viaJina('https://animeyt.cc/wp-json/aniyt/v1/');
  try {
    const j = JSON.parse(strip(r.body));
    console.log('  rutas:', Object.keys(j.routes).join('\n   '));
  } catch (e) {
    console.log('  error', e.message, clip(r.body, 300));
  }

  console.log(`\n${'='.repeat(72)}\n## animeyt búsqueda y ficha`);
  const s = await viaJina('https://animeyt.cc/wp-json/aniyt/v1/catalog/search?q=one%20piece');
  let item = null;
  try {
    const j = JSON.parse(strip(s.body));
    console.log('  results', j.results.length);
    console.log('  item0:', JSON.stringify(j.results[0]));
    item = j.results.find((x) => /^TV|Serie|Anime/i.test(x.type || '')) || j.results[0];
  } catch (e) {
    console.log('  error', e.message, clip(s.body, 300));
  }
  if (item) {
    console.log('  elegido:', item.title, item.url);
    await sleep(4000);
    const f = await viaJina(item.url);
    const h = String(f.body);
    console.log('\n  ficha', f.status, 'len', h.length);
    console.log('   data:', uniq((h.match(/data-[a-z-]+=["'][^"']{2,120}["']/gi) || [])).filter((x) => /ep|post|id|slug|url|player|video|source/i.test(x)).slice(0, 16).join(' | ') || '-');
    for (const kw of ['Episodios', 'episodio', 'player', 'iframe', 'ver-', 'aniyt/v1']) {
      for (const c of around(h, kw, 140, 420, 2)) console.log(`   [${kw}]`, c);
    }
    const js = uniq((h.match(/src=["']([^"']*themes\/aniyt[^"']+\.js[^"']*)["']/gi) || [])).slice(0, 8);
    console.log('   js tema:', js.join(' | ') || '-');
    for (const jsu of js.slice(0, 2)) {
      const u = (/src=["']([^"']+)/.exec(jsu) || [])[1];
      if (!u) continue;
      await sleep(3000);
      const jf = await viaJina(u.startsWith('http') ? u : `https://animeyt.cc${u}`);
      const jb = String(jf.body);
      console.log(`\n   ${u} -> ${jf.status} len=${jb.length}`);
      for (const kw of ['aniyt/v1', 'episode', 'player', 'iframe', 'rest_route', 'ajax']) {
        for (const c of around(jb, kw, 120, 380, 2)) console.log(`     [${kw}]`, c);
      }
    }
  }

  console.log('\nDONE');
})();
