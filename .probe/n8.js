/* Sonda 8: ajax/embed de princess, diagnóstico de utelevision y API de animeyt. */
'use strict';

const { getPageFallback, postForm } = require('../stremio-kdramahls/lib/http');
const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const clip = (s, n = 500) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function page(url, opts = {}) {
  try {
    const p = await getPageFallback(url, { timeoutMs: opts.timeout || 20000 });
    return { ...p, ok: true };
  } catch (e) {
    return { url, body: '', status: 0, ok: false, error: e.message };
  }
}

async function post(url, data, referer, extra = {}) {
  try {
    const r = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'text/html, */*; q=0.01',
        Referer: referer || url,
        ...extra,
      },
      body: new URLSearchParams(data).toString(),
    });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  }
}

function around(html, needle, before = 150, after = 400, max = 3) {
  const s = String(html);
  const out = [];
  let i = -1;
  while (out.length < max && (i = s.indexOf(needle, i + 1)) >= 0) out.push(clip(s.slice(Math.max(0, i - before), i + after), before + after));
  return out;
}

(async () => {
  // --------------------------------------------------------------- princess
  console.log(`\n${'='.repeat(72)}\n## princess ajax/embed`);
  const ep = 'https://www.doramasprincess.com/serie/the-double-582-1-season-1-episode';
  const p = await page(ep);
  const h = String(p.body);
  console.log('  ficha', p.status, 'len', h.length);
  console.log('  _URL:', around(h, '_URL', 120, 200, 2).join(' || ') || '-');
  console.log('  csrf meta:', uniq((h.match(/<meta[^>]+(?:csrf|token)[^>]*>/gi) || [])).slice(0, 4).join(' | ') || '-');
  const app = await page('https://www.doramasprincess.com/app/theme/assets/js/app.js?v=1.0.1');
  console.log('  app.js _URL:', around(app.body, '_URL', 120, 200, 2).join(' || ') || '-');
  console.log('  app.js ajax:', around(app.body, 'ajax', 100, 200, 3).join(' || ') || '-');

  for (const base of ['', '/app', '/public']) {
    for (const id of ['26773', '26774']) {
      const u = `https://www.doramasprincess.com${base}/ajax/embed`;
      const r = await post(u, { id }, ep);
      console.log(`\n  POST ${u} id=${id} -> ${r.status} len=${String(r.body).length}`);
      console.log('   ', clip(r.body, 400));
      const m = /src=["']([^"']+)/i.exec(String(r.body));
      if (m) {
        const url = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
        const out = await resolveEmbedList([{ url }], { referer: ep, probe: true, budgetMs: 24000 });
        console.log('    resolve:', `HLS ${out.length}`, out.slice(0, 3).map((x) => `${x.quality} ${clip(x.url, 80)}`).join(' | '));
      }
    }
  }

  // ------------------------------------------------------------ utelevision
  console.log(`\n${'='.repeat(72)}\n## utelevision diagnóstico`);
  const links = [
    'https://www.2embed.cc/embed/tt0113243',
    'https://embed.smashystream.com/playere.php?imdb=tt0113243',
    'https://databasegdriveplayer.xyz/player.php?imdb=tt0113243',
    'https://vidsrc.me/embed/tt0113243/',
  ];
  const out = await resolveEmbedList(links.map((url) => ({ url })), { referer: 'https://utelevision.to/movie/hackers-1995', probe: true, budgetMs: 30000 });
  console.log('  HLS', out.length);
  const diag = (out && out.diag) || null;
  console.log('  diag:', clip(JSON.stringify(diag), 1800));

  // ---------------------------------------------------------------- animeyt
  console.log(`\n${'='.repeat(72)}\n## animeyt api (reintento)`);
  await sleep(20000);
  for (const u of [
    'https://animeyt.cc/wp-json/aniyt/v1/catalog/search?q=naruto',
    'https://animeyt.cc/wp-json/wp/v2/search?search=naruto',
    'https://animeyt.cc/wp-json/aniyt/v1/catalog/search?search=naruto',
  ]) {
    const r = await page(u, { timeout: 30000 });
    console.log(`\n  ${u} -> ${r.status} ${r.ok ? '' : r.error} via=${r.via || 'directo'} len=${String(r.body).length}`);
    console.log('   ', clip(r.body, 600));
    await sleep(12000);
  }

  console.log('\nDONE');
})();
