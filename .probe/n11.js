/* Sonda 11: rutas de la API de animeyt y resolución de la cadena de utelevision. */
'use strict';

const { getPageFallback } = require('../stremio-kdramahls/lib/http');
const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const clip = (s, n = 600) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];

async function viaJina(url) {
  try {
    const r = await fetch(`https://r.jina.ai/${url}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'x-return-format': 'html',
        Accept: '*/*',
      },
      signal: AbortSignal.timeout(25000),
    });
    const body = await r.text();
    return { status: r.status, body };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  }
}

async function page(url, opts = {}) {
  try {
    const p = await getPageFallback(url, { timeoutMs: opts.timeout || 22000 });
    return { ...p, ok: true };
  } catch (e) {
    return { url, body: '', status: 0, ok: false, error: e.message };
  }
}

const strip = (html) => String(html || '').replace(/^[\s\S]*?<pre[^>]*>/i, '').replace(/<\/pre>[\s\S]*$/i, '');

(async () => {
  console.log(`\n${'='.repeat(72)}\n## animeyt rutas`);
  const routes = await viaJina('https://animeyt.cc/wp-json/aniyt/v1/');
  console.log('  rutas', routes.status, 'len', String(routes.body).length);
  console.log('  ', clip(strip(routes.body), 1500));

  for (const q of ['q=one%20piece', 'q=one-piece', 'search=one%20piece', 'q=dragon%20ball', 'q=a']) {
    const r = await viaJina(`https://animeyt.cc/wp-json/aniyt/v1/catalog/search?${q}`);
    const body = strip(r.body);
    let n = '-';
    let first = '';
    try {
      const j = JSON.parse(body);
      n = Array.isArray(j.results) ? j.results.length : JSON.stringify(j).slice(0, 60);
      first = (j.results && j.results[0]) ? JSON.stringify(j.results[0]).slice(0, 200) : '';
    } catch (_) { /* nada */ }
    console.log(`   ${q} -> ${r.status} results=${n} ${first}`);
    await new Promise((res) => setTimeout(res, 3000));
  }

  console.log(`\n${'='.repeat(72)}\n## utelevision cadena`);
  const vs = await page('https://vidsrc.me/vs_src.php?type=movie&id=tt0113243&_=' + Date.now());
  let src = '';
  try { src = JSON.parse(vs.body).src || ''; } catch (_) { /* nada */ }
  console.log('  vs_src ->', src || clip(vs.body, 200));
  if (src) {
    const p = await page(src);
    const b = String(p.body);
    console.log(`  player ${src.slice(0, 60)} -> ${p.status} len=${b.length}`);
    console.log('   iframes:', uniq((b.match(/<iframe\b[^>]*>/gi) || [])).slice(0, 3).map((x) => clip(x, 260)).join(' | ') || '-');
    console.log('   m3u8:', uniq((b.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/gi) || [])).slice(0, 3).join(' | ') || '-');
    console.log('   sources:', clip((b.match(/(?:sources|file|playlist)\s*[:=]\s*[\[{][\s\S]{0,300}/i) || [])[0], 400) || '-');
    console.log('   hosts:', uniq((b.match(/https?:\/\/[a-z0-9.-]+/gi) || [])).filter((x) => !/google|gstatic|cloudflare|w3\.org|github|fonts/i.test(x)).slice(0, 12).join(' | '));
    const out = await resolveEmbedList([{ url: src }], { referer: 'https://vidsrc.me/', probe: true, budgetMs: 28000 });
    console.log('   resolve: HLS', out.length, clip(JSON.stringify(out.diag), 600));
  }

  console.log('\nDONE');
})();
