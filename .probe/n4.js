/* Sonda 4: con las utilidades reales del addon (reader incluido). */
'use strict';

const { getPageFallback } = require('../stremio-kdramahls/lib/http');
const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');
const { extractEmbeds } = require('../stremio-kdramahls/lib/embeds');

const clip = (s, n = 420) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];
const tagsOf = (s, re) => [...String(s).matchAll(re)].map((m) => m[0]);

async function page(url, opts = {}) {
  try {
    const p = await getPageFallback(url, { timeoutMs: opts.timeout || 20000 });
    return { ...p, ok: true };
  } catch (e) {
    return { url, body: '', status: 0, ok: false, error: e.message };
  }
}

function dump(label, html, base) {
  const s = String(html || '');
  console.log(`\n  ${label} len=${s.length} m3u8=${(s.match(/\.m3u8/gi) || []).length}`);
  console.log('   iframes:', uniq(tagsOf(s, /<iframe\b[^>]*>/gi)).slice(0, 5).map((x) => clip(x, 300)).join(' | ') || '-');
  console.log('   data:', uniq(tagsOf(s, /data-[a-z-]+=["'][^"']{4,180}["']/gi)).slice(0, 12).join(' | ') || '-');
  console.log('   fichas:', uniq((s.match(/href=["']([^"']*\/(?:tv|anime|serie|movie|movies|pelicula|episode|episodio|ver)\/[^"']*)["']/gi) || [])).slice(0, 10).join(' | ') || '-');
  console.log('   embeds:', extractEmbeds(s, base).slice(0, 6).map((e) => e.url).join(' | ') || '-');
}

async function resolve(list, referer) {
  const urls = uniq((list || []).map((e) => e.url).filter(Boolean));
  if (!urls.length) return 'sin embeds';
  const out = await resolveEmbedList(urls.slice(0, 8).map((url) => ({ url })), { referer, probe: true, budgetMs: 26000 });
  return `HLS ${out.length} · ${out.slice(0, 4).map((x) => `${x.quality} ${clip(x.url, 90)}`).join(' | ')}`;
}

(async () => {
  // ---------------------------------------------------------------- animeyt
  console.log(`\n${'='.repeat(72)}\n## animeyt.cc`);
  const search = await page('https://animeyt.cc/?s=naruto', { timeout: 25000 });
  console.log('  search via:', search.via || 'directo', search.status, search.ok ? '' : search.error);
  dump('busqueda', search.body, 'https://animeyt.cc/');
  const ficha = 'https://animeyt.cc/tv/naruto/';
  const det = await page(ficha, { timeout: 25000 });
  dump(`ficha ${ficha} (${det.via || 'directo'})`, det.body, ficha);
  console.log('   resolve:', await resolve(extractEmbeds(det.body, ficha), ficha));

  // ------------------------------------------------------------ utelevision
  console.log(`\n${'='.repeat(72)}\n## utelevision.to`);
  for (const u of [
    'https://utelevision.to/movie/hackers-1995',
    'https://utelevision.to/episode/gomorra-la-serie-2014/S01E01',
  ]) {
    const p = await page(u);
    dump(`${u} (${p.status})`, p.body, u);
    console.log('   scripts:', uniq(tagsOf(p.body, /<script[^>]+src=["'][^"']+["']/gi)).slice(0, 8).join(' | ') || '-');
    console.log('   resolve:', await resolve(extractEmbeds(p.body, u), u));
    console.log('   buscador:', uniq(tagsOf(p.body, /(?:action|href)=["'][^"']*search[^"']*["']/gi)).slice(0, 6).join(' | ') || '-');
  }
  const js = await page('https://utelevision.to/style/dark-xt/js/main.js');
  const m = String(js.body);
  for (const kw of ['search', 'ajax', 'api', '/filter']) {
    const i = m.toLowerCase().indexOf(kw);
    if (i >= 0) console.log(`   main.js ${kw}:`, clip(m.slice(Math.max(0, i - 120), i + 200), 320));
  }

  // --------------------------------------------------------------- princess
  console.log(`\n${'='.repeat(72)}\n## doramasprincess.com`);
  const pr = await page('https://www.doramasprincess.com/serie/the-double-582');
  const ph = String(pr.body);
  console.log('  ficha', pr.status, 'len', ph.length);
  console.log('   hrefs 582:', uniq(tagsOf(ph, /href=["'][^"']*582[^"']*["']/gi)).slice(0, 12).join(' | ') || '-');
  const inline = tagsOf(ph, /<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi);
  const interesting = inline.filter((s) => /episode|player|ggplay|ajax|api|servidor/i.test(s));
  console.log('   inline scripts:', interesting.length);
  for (const s of interesting.slice(0, 4)) console.log('    ---', clip(s, 700));
  const gg = await page('https://ggplay-svc.e1372130d6ba.workers.dev/s.js');
  console.log('\n   ggplay-svc s.js:', gg.status, 'len', String(gg.body).length);
  console.log('    ', clip(gg.body, 1500));
  for (const u of [
    'https://www.doramasprincess.com/serie/the-double-582?ep=1',
    'https://www.doramasprincess.com/serie/the-double-582/episodio-1',
    'https://www.doramasprincess.com/watch/the-double-582-1x1',
  ]) {
    const r = await page(u);
    console.log(`   ${u} -> ${r.status} len=${String(r.body).length} m3u8=${(String(r.body).match(/\.m3u8/gi) || []).length}`);
    if (r.status === 200 && String(r.body).length > 20000) {
      console.log('    embeds:', extractEmbeds(r.body, u).slice(0, 5).map((e) => e.url).join(' | ') || '-');
      console.log('    resolve:', await resolve(extractEmbeds(r.body, u), u));
    }
  }

  // ------------------------------------------------------------------- lat
  console.log(`\n${'='.repeat(72)}\n## doramaslat.com (doo_player_ajax)`);
  for (const nume of ['1', 'streamaly']) {
    try {
      const r = await fetch('https://doramaslat.com/wp-admin/admin-ajax.php', {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: 'https://doramaslat.com/episodes/acaramelados-1x1/',
        },
        body: new URLSearchParams({ action: 'doo_player_ajax', post: '19477', nume, type: 'tv' }).toString(),
      });
      const body = await r.text();
      console.log(`\n  nume=${nume} -> ${r.status} len=${body.length}: ${clip(body, 500)}`);
      const emb = extractEmbeds(body, 'https://doramaslat.com/episodes/acaramelados-1x1/');
      console.log('   embeds:', emb.slice(0, 5).map((e) => e.url).join(' | ') || '-');
      if (emb.length) console.log('   resolve:', await resolve(emb, 'https://doramaslat.com/episodes/acaramelados-1x1/'));
    } catch (e) {
      console.log(`  nume=${nume} error: ${e.message}`);
    }
  }

  console.log('\nDONE');
})();
