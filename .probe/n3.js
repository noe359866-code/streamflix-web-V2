/* Sonda 3: desbloquear animeyt, rutas de utelevision, reproductor de princess y episodio de lat. */
'use strict';

const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const clip = (s, n = 400) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

async function get(url, opts = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(opts.timeout || 15000),
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.6',
      },
    });
    return { url: r.url, status: r.status, body: await r.text(), ms: Date.now() - t0 };
  } catch (e) {
    return { url, status: 0, error: e.message, body: '', ms: Date.now() - t0 };
  }
}

const locs = (xml) => [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);
const uniq = (a) => [...new Set(a)];

function attrs(html) {
  const s = String(html);
  return {
    iframes: uniq(tagsOf(s, /<iframe\b[^>]*>/gi)).slice(0, 6).map((x) => clip(x, 300)),
    data: uniq(tagsOf(s, /data-[a-z-]+=["'][^"']{4,200}["']/gi)).slice(0, 14),
    scripts: uniq(tagsOf(s, /<script[^>]+src=["'][^"']+["']/gi)).slice(0, 10),
    apis: uniq((s.match(/["'](\/(?:api|wp-json|ajax|player)[^"'\s]{0,80})["']/gi) || [])).slice(0, 12),
    embedWords: uniq((s.match(/(?:servidor|server|reproductor|embed|player)[^<>"']{0,60}/gi) || [])).slice(0, 8),
    m3u8: (s.match(/\.m3u8/gi) || []).length,
  };
}

function tagsOf(s, re) {
  return [...String(s).matchAll(re)].map((m) => m[0]);
}

function routePrefixes(html, base) {
  const seen = new Map();
  for (const m of String(html).matchAll(/href=["']([^"']+)["']/gi)) {
    let u; try { u = new URL(m[1], base); } catch { continue; }
    if (u.host !== new URL(base).host) continue;
    const p = u.pathname.split('/').filter(Boolean);
    const key = '/' + (p[0] || '');
    if (!seen.has(key)) seen.set(key, u.pathname);
  }
  return [...seen.entries()].map(([k, v]) => `${k} (${v.slice(0, 50)})`).slice(0, 18);
}

async function embedsFrom(html, pageUrl) {
  const a = attrs(html);
  const urls = [];
  for (const t of a.iframes) {
    const m = /src=["']([^"']+)/i.exec(t);
    if (m) urls.push(new URL(m[1], pageUrl).toString());
  }
  for (const d of a.data) {
    if (!/^(src|data-src|data-embed|data-url|data-player|data-file)$/i.test(d.split('=')[0])) continue;
    const m = /=["']([^"']+)/i.exec(d);
    if (m && /^https?:|^\/\//.test(m[1])) urls.push(new URL(m[1], pageUrl).toString());
  }
  return uniq(urls);
}

(async () => {
  // ---------------------------------------------------------------- animeyt
  console.log(`\n${'='.repeat(72)}\n## animeyt (por lector)`);
  for (const u of [
    'https://r.jina.ai/https://animeyt.cc/',
    'https://r.jina.ai/https://animeyt.cc/?s=naruto',
    'https://r.jina.ai/https://animeyt.cc/wp-json/',
    'https://r.jina.ai/https://animeyt.cc/sitemap.xml',
  ]) {
    const r = await get(u, { timeout: 25000 });
    console.log(`\n  ${u} -> ${r.status} ${r.ms}ms len=${r.body.length}`);
    console.log('   head:', clip(r.body, 500));
    console.log('   rutas:', routePrefixes(r.body, 'https://animeyt.cc').join(' | ') || '-');
  }
  for (const h of ['animeyt.com', 'animeyt.net', 'animeyt.me', 'animeyt.org', 'animeyt.co']) {
    const r = await get(`https://${h}/`, { timeout: 8000 });
    console.log(`  ${h} -> ${r.status} len=${r.body.length} ${clip((/<title[^>]*>([\s\S]{0,80}?)<\/title>/i.exec(r.body) || [])[1], 80)}`);
  }

  // ------------------------------------------------------------ utelevision
  console.log(`\n${'='.repeat(72)}\n## utelevision.to`);
  for (const m of ['movies-1', 'series-1', 'episodes-1']) {
    const r = await get(`https://utelevision.to/utelevision-to-${m}.xml`, { timeout: 30000 });
    const l = locs(r.body);
    console.log(`  ${m}.xml -> ${r.status} ${r.ms}ms len=${r.body.length} locs=${l.length} ej=${l.slice(0, 3).join(' ')}`);
  }
  const home = await get('https://utelevision.to/');
  console.log('  home rutas:', routePrefixes(home.body, 'https://utelevision.to').join(' | '));
  console.log('  home apis:', attrs(home.body).apis.join(' | ') || '-');
  console.log('  home scripts:', attrs(home.body).scripts.join(' | ') || '-');
  const srch = await get('https://utelevision.to/search?q=casa');
  console.log(`\n  search?q=casa -> ${srch.status} len=${srch.body.length} rutas=${routePrefixes(srch.body, 'https://utelevision.to').join(' | ')}`);
  console.log('   cards:', uniq((srch.body.match(/href=["']([^"']*\/(?:movies|series|watch|movie)\/[^"']*)["']/gi) || [])).slice(0, 6).join(' | ') || '-');

  // --------------------------------------------------------------- princess
  console.log(`\n${'='.repeat(72)}\n## doramasprincess.com`);
  const s = await get('https://www.doramasprincess.com/search/goblin');
  console.log(`  /search/goblin -> ${s.status} len=${s.body.length}`);
  console.log('   rutas:', routePrefixes(s.body, 'https://www.doramasprincess.com').join(' | '));
  console.log('   cards:', uniq((s.body.match(/href=["']([^"']*(?:serie|serie-s|pelicula)[^"']*)["']/gi) || [])).slice(0, 8).join(' | ') || '-');
  console.log('   texto:', clip(s.body.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' '), 400));

  for (const u of [
    'https://www.doramasprincess.com/serie/the-double-582',
    'https://www.doramasprincess.com/serie/the-double-582/1x1',
    'https://www.doramasprincess.com/ver/the-double-582-1x1',
    'https://www.doramasprincess.com/episodio/the-double-582-1x1',
  ]) {
    const r = await get(u);
    const a = attrs(r.body);
    console.log(`\n  ${u} -> ${r.status} len=${r.body.length} m3u8=${a.m3u8}`);
    console.log('   iframes:', a.iframes.join(' | ') || '-');
    console.log('   data:', a.data.join(' | ') || '-');
    console.log('   apis:', a.apis.join(' | ') || '-');
    console.log('   scripts:', a.scripts.join(' | ') || '-');
    console.log('   embedWords:', a.embedWords.join(' | ') || '-');
  }
  const js = uniq((s.body.match(/src=["']([^"']+\.js[^"']*)["']/gi) || [])).slice(0, 8);
  console.log('   js:', js.join(' | ') || '-');

  // ------------------------------------------------------------------- lat
  console.log(`\n${'='.repeat(72)}\n## doramaslat episodio`);
  for (const u of [
    'https://doramaslat.com/episodes/acaramelados-1x1/',
    'https://doramaslat.com/tvshows/goblin-el-solitario-ser-inmortal-doramas-latino/',
  ]) {
    const r = await get(u, { timeout: 20000 });
    const a = attrs(r.body);
    console.log(`\n  ${u} -> ${r.status} ${r.ms}ms len=${r.body.length} m3u8=${a.m3u8}`);
    console.log('   iframes:', a.iframes.join(' | ') || '-');
    console.log('   data:', a.data.join(' | ') || '-');
    console.log('   opt:', uniq(tagsOf(r.body, /<li[^>]*(?:dooplay_player_option|player_option)[^>]*>/gi)).slice(0, 4).join(' | ') || '-');
    console.log('   optAll:', uniq(tagsOf(r.body, /data-(?:post|nume|type)=["'][^"']+["']/gi)).slice(0, 10).join(' | ') || '-');
    console.log('   apis:', a.apis.join(' | ') || '-');
    const emb = await embedsFrom(r.body, u);
    console.log('   embeds:', emb.join(' | ') || '-');
    if (emb.length) {
      const list = await resolveEmbedList(emb.slice(0, 6).map((url) => ({ url })), { referer: u, probe: true, budgetMs: 25000 });
      console.log('   resolve: HLS', list.length, list.slice(0, 4).map((x) => `${x.quality} ${clip(x.url, 80)}`).join(' | '));
    }
  }

  console.log('\nDONE');
})();
