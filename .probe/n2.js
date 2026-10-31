/* Sonda 2: buscadores, fichas y reproductores de las cuatro webs. */
'use strict';

const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const clip = (s, n = 400) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

async function get(url, opts = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(opts.timeout || 12000),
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

const tags = (html, re, n = 6, w = 260) => [...String(html).matchAll(re)]
  .slice(0, n)
  .map((m) => clip(m[0], w));

const locs = (xml) => [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);

function playerHints(html) {
  const s = String(html);
  return {
    m3u8: (s.match(/\.m3u8/gi) || []).length,
    iframes: tags(s, /<iframe\b[^>]*>/gi, 6, 320),
    dataSrc: tags(s, /data-(?:src|embed|url|player|video|server|u)=["'][^"']{6,220}["']/gi, 10, 240),
    dooplay: (s.match(/dooplay_player_option/gi) || []).length,
    players: tags(s, /(?:vimeos|filemoon|dood|streamwish|ok\.ru|voe\.sx|streamtape|mixdrop|vidhide|streamhg|waaw|iplayerhls|vpge|cubeembed|mp4upload|byseraguci)[^"'\s<]{0,90}/gi, 8, 160),
  };
}

async function tryResolve(urls, referer) {
  if (!urls.length) return 'sin embeds';
  const list = await resolveEmbedList(urls.map((url) => ({ url })), { referer, probe: true, budgetMs: 25000 });
  const diag = list.map((x) => `${x.quality || '?'} ${clip(x.url, 90)}`).slice(0, 5);
  return `HLS ${list.length}${diag.length ? ` · ${diag.join(' | ')}` : ''}`;
}

(async () => {
  // ---------------------------------------------------------------- animeyt
  console.log(`\n${'='.repeat(72)}\n## animeyt.cc`);
  for (const u of [
    'https://animeyt.cc/',
    'https://r.jina.ai/https://animeyt.cc/',
    'https://animeyt.tv/',
    'https://animeyt.la/',
    'https://animeyt.io/',
    'https://animeyt.es/',
  ]) {
    const r = await get(u, { timeout: 15000 });
    const t = (/<title[^>]*>([\s\S]{0,120}?)<\/title>/i.exec(r.body) || [])[1];
    console.log(`\n  ${u} -> ${r.status} ${r.ms}ms len=${r.body.length} final=${clip(r.url, 70)}`);
    console.log('   title:', clip(t, 120), r.error ? `err=${r.error}` : '');
    if (r.status === 200 && r.body.length > 5000) {
      console.log('   hints:', JSON.stringify(playerHints(r.body)).slice(0, 400));
      console.log('   rutas:', tags(r.body, /href=["'](\/[a-z0-9-]{2,30}\/[^"']*)["']/gi, 10, 80).join(' | '));
    }
  }

  // ------------------------------------------------------------ utelevision
  console.log(`\n${'='.repeat(72)}\n## utelevision.to`);
  const idx = await get('https://utelevision.to/utelevision-to-sitemap-index.xml');
  const maps = locs(idx.body);
  console.log(`  sitemap-index ${idx.status} maps=${maps.length}: ${maps.slice(0, 8).join(' ')}`);
  const urls = [];
  for (const m of maps.slice(0, 3)) {
    // eslint-disable-next-line no-await-in-loop
    const r = await get(m);
    const l = locs(r.body);
    console.log(`   ${m} ${r.status} locs=${l.length} ej=${l.slice(0, 4).join(' ')}`);
    urls.push(...l);
  }
  for (const u of [
    'https://utelevision.to/search?q=la+casa+de+papel',
    'https://utelevision.to/buscar?q=la+casa+de+papel',
    'https://utelevision.to/search/la-casa-de-papel',
    'https://utelevision.to/?s=la+casa+de+papel',
  ]) {
    const r = await get(u);
    const links = tags(r.body, /href=["'](\/(?:movies|series|peliculas|show)\/[^"']+)["']/gi, 6, 90);
    console.log(`   ${u} -> ${r.status} len=${r.body.length} fichas=${links.length} ${links.slice(0, 3).join(' ')}`);
  }
  const sample = urls.find((u) => /\/(movies|series|show)\//.test(u)) || urls[0];
  if (sample) {
    const r = await get(sample);
    const h = playerHints(r.body);
    console.log(`\n  ficha ${sample} -> ${r.status} len=${r.body.length}`);
    console.log('   iframes:', h.iframes.join(' | ') || '-');
    console.log('   dataSrc:', h.dataSrc.join(' | ') || '-');
    console.log('   players:', h.players.join(' | ') || '-');
    console.log('   m3u8:', h.m3u8);
    const emb = [...h.iframes.map((x) => (/src=["']([^"']+)/.exec(x) || [])[1]),
      ...h.dataSrc.map((x) => (/=["']([^"']+)/.exec(x) || [])[1])].filter(Boolean);
    console.log('   resolve:', await tryResolve(emb.slice(0, 6), sample));
  }

  // --------------------------------------------------------------- princess
  console.log(`\n${'='.repeat(72)}\n## doramasprincess.com`);
  for (const u of [
    'https://www.doramasprincess.com/search?q=goblin',
    'https://www.doramasprincess.com/buscar?q=goblin',
    'https://www.doramasprincess.com/search/goblin',
    'https://www.doramasprincess.com/?s=goblin',
  ]) {
    const r = await get(u);
    const links = tags(r.body, /href=["'](\/serie\/[^"']+)["']/gi, 6, 90);
    console.log(`   ${u} -> ${r.status} len=${r.body.length} series=${links.length} ${links.slice(0, 3).join(' ')}`);
  }
  const ficha = 'https://www.doramasprincess.com/serie/the-double-582';
  const p = await get(ficha);
  const ph = playerHints(p.body);
  console.log(`\n  ficha ${ficha} -> ${p.status} len=${p.body.length}`);
  console.log('   iframes:', ph.iframes.join(' | ') || '-');
  console.log('   dataSrc:', ph.dataSrc.join(' | ') || '-');
  console.log('   players:', ph.players.join(' | ') || '-');
  console.log('   m3u8:', ph.m3u8);
  console.log('   hrefs:', tags(p.body, /href=["']([^"']*(?:capitulo|episodio|\/ver\/|\d+x\d+)[^"']*)["']/gi, 8, 100).join(' | ') || '-');
  const emb2 = [...ph.iframes.map((x) => (/src=["']([^"']+)/.exec(x) || [])[1]),
    ...ph.dataSrc.map((x) => (/=["']([^"']+)/.exec(x) || [])[1])].filter(Boolean);
  console.log('   resolve:', await tryResolve(emb2.slice(0, 6), ficha));

  // ------------------------------------------------------------------- lat
  console.log(`\n${'='.repeat(72)}\n## doramaslat.com`);
  const posts = await get('https://doramaslat.com/post-sitemap.xml');
  const pl = locs(posts.body);
  console.log(`  post-sitemap ${posts.status} locs=${pl.length}`);
  for (const u of pl.slice(0, 12)) console.log('   ', u);
  const s = await get('https://doramaslat.com/?s=goblin');
  console.log(`\n  busqueda /?s=goblin -> ${s.status} len=${s.body.length} articulos=${(s.body.match(/<article/gi) || []).length}`);
  console.log('   cards:', tags(s.body, /href=["'](https:\/\/doramaslat\.com\/(?:tvshows|movies)\/[^"']+)["']/gi, 6, 100).join(' | ') || '-');
  const lf = pl.find((u) => /\/tvshows\//.test(u)) || 'https://doramaslat.com/tvshows/acaramelados-doramas-latino/';
  const lr = await get(lf);
  const lh = playerHints(lr.body);
  console.log(`\n  ficha ${lf} -> ${lr.status} len=${lr.body.length} dooplay=${lh.dooplay}`);
  console.log('   iframes:', lh.iframes.join(' | ') || '-');
  console.log('   dataSrc:', lh.dataSrc.join(' | ') || '-');
  console.log('   players:', lh.players.join(' | ') || '-');
  console.log('   m3u8:', lh.m3u8);
  const opts = tags(lr.body, /<li[^>]*dooplay_player_option[^>]*>/gi, 4, 300);
  console.log('   opciones:', opts.join(' | ') || '-');
  console.log('   hrefs:', tags(lr.body, /href=["']([^"']*(?:temporada|season|episodio|episode|\d+x\d+)[^"']*)["']/gi, 8, 110).join(' | ') || '-');
  const emb3 = [...lh.iframes.map((x) => (/src=["']([^"']+)/.exec(x) || [])[1]),
    ...lh.dataSrc.map((x) => (/=["']([^"']+)/.exec(x) || [])[1])].filter(Boolean);
  console.log('   resolve:', await tryResolve(emb3.slice(0, 6), lf));

  console.log('\nDONE');
})();
