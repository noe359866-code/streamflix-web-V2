/* Sonda 5: API de animeyt, reproductores de utelevision, episodio de princess y película de lat. */
'use strict';

const { getPageFallback, postForm } = require('../stremio-kdramahls/lib/http');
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

async function resolve(list, referer) {
  const urls = uniq((list || []).map((e) => e.url).filter(Boolean));
  if (!urls.length) return 'sin embeds';
  const out = await resolveEmbedList(urls.slice(0, 8).map((url) => ({ url })), { referer, probe: true, budgetMs: 24000 });
  return `HLS ${out.length} · ${out.slice(0, 4).map((x) => `${x.quality} ${clip(x.url, 90)}`).join(' | ')}`;
}

(async () => {
  // ---------------------------------------------------------------- animeyt
  console.log(`\n${'='.repeat(72)}\n## animeyt.cc api`);
  for (const u of [
    'https://animeyt.cc/wp-json/aniyt/v1/catalog/search?q=naruto',
    'https://animeyt.cc/wp-json/aniyt/v1/catalog/search?search=naruto',
    'https://animeyt.cc/?rest_route=/aniyt/v1/catalog/search&q=naruto',
    'https://animeyt.cc/wp-json/aniyt/v1/',
  ]) {
    const r = await page(u, { timeout: 25000 });
    console.log(`\n  ${u} -> ${r.status} ${r.ok ? '' : r.error} len=${String(r.body).length}`);
    console.log('   ', clip(r.body, 700));
  }
  const f = await page('https://animeyt.cc/tv/naruto/', { timeout: 25000 });
  const fh = String(f.body);
  console.log('\n  ficha naruto len=', fh.length);
  console.log('   hrefs naruto:', uniq(tagsOf(fh, /href=["']([^"']*naruto[^"']*)["']/gi)).slice(0, 14).join(' | ') || '-');
  console.log('   eps:', uniq(tagsOf(fh, /data-(?:episode|ep|episodes|slug|post)=["'][^"']{1,80}["']/gi)).slice(0, 14).join(' | ') || '-');
  console.log('   player tags:', uniq(tagsOf(fh, /<(?:div|section|video)[^>]*(?:player|video|episodios?)[^>]*>/gi)).slice(0, 8).map((x) => clip(x, 220)).join(' | ') || '-');

  // ------------------------------------------------------------ utelevision
  console.log(`\n${'='.repeat(72)}\n## utelevision reproductores`);
  for (const u of [
    'https://utelevision.to/mPlayer?movieid=hackers-1995&stream=stream1',
    'https://utelevision.to/sPlayer?serieid=gomorra-la-serie-2014&episodeid=S01E01&stream=stream1',
  ]) {
    const r = await page(u);
    const h = String(r.body);
    console.log(`\n  ${u} -> ${r.status} len=${h.length} m3u8=${(h.match(/\.m3u8/gi) || []).length}`);
    console.log('    heads:', clip(h, 700));
    console.log('    m3u8 urls:', uniq((h.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/gi) || [])).slice(0, 5).join(' | ') || '-');
    console.log('    iframes:', uniq(tagsOf(h, /<iframe\b[^>]*>/gi)).slice(0, 5).map((x) => clip(x, 250)).join(' | ') || '-');
    console.log('    fuentes:', uniq(tagsOf(h, /(?:file|src|source)\s*[:=]\s*["'][^"']{8,200}["']/gi)).slice(0, 8).map((x) => clip(x, 180)).join(' | ') || '-');
  }
  for (const u of [
    'https://utelevision.to/search?search=casa',
    'https://utelevision.to/search?s=casa',
    'https://utelevision.to/search/casa',
    'https://utelevision.to/search?keyword=casa',
  ]) {
    const r = await page(u);
    const cards = uniq((String(r.body).match(/href=["'](\/(?:movie|serie)\/[^"'?]+)["']/gi) || [])).slice(0, 4);
    console.log(`  ${u} -> ${r.status} len=${String(r.body).length} cards=${cards.length} ${cards.join(' ')}`);
  }
  try {
    const r = await postForm('https://utelevision.to/ajax/embed', { id: 'hackers-1995' }, { referer: 'https://utelevision.to/movie/hackers-1995' });
    console.log('\n  ajax/embed ->', r.status, clip(r.body, 400));
  } catch (e) {
    console.log('\n  ajax/embed error:', e.message);
  }

  // --------------------------------------------------------------- princess
  console.log(`\n${'='.repeat(72)}\n## princess episodio`);
  for (const u of [
    'https://www.doramasprincess.com/serie/the-double-582-1-season-1-episode',
    'https://www.doramasprincess.com/serie/the-double-582-episode-1',
  ]) {
    const r = await page(u);
    const h = String(r.body);
    console.log(`\n  ${u} -> ${r.status} len=${h.length} m3u8=${(h.match(/\.m3u8/gi) || []).length}`);
    console.log('    iframes:', uniq(tagsOf(h, /<iframe\b[^>]*>/gi)).slice(0, 5).map((x) => clip(x, 260)).join(' | ') || '-');
    console.log('    data:', uniq(tagsOf(h, /data-[a-z-]+=["'][^"']{4,160}["']/gi)).filter((x) => /player|video|episode|server|src|url|file|id/i.test(x)).slice(0, 12).join(' | ') || '-');
    console.log('    scripts:', uniq(tagsOf(h, /<script[^>]+src=["'][^"']+["']/gi)).slice(0, 10).join(' | ') || '-');
    const inline = tagsOf(h, /<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi).filter((s) => /player|episode|ggplay|ajax|\/api\//i.test(s));
    for (const s of inline.slice(0, 3)) console.log('    inline:', clip(s, 900));
    console.log('    embeds:', extractEmbeds(h, u).slice(0, 6).map((e) => e.url).join(' | ') || '-');
    console.log('    resolve:', await resolve(extractEmbeds(h, u), u));
  }

  // ------------------------------------------------------------------- lat
  console.log(`\n${'='.repeat(72)}\n## doramaslat pelicula`);
  const movie = 'https://doramaslat.com/movies/mision-secreta-pelicula-en-espanol-latino/';
  const mv = await page(movie);
  console.log(`  ${movie} -> ${mv.status} len=${String(mv.body).length}`);
  console.log('   opciones:', uniq(tagsOf(mv.body, /<li[^>]*(?:dooplay_player_option|player_option)[^>]*>/gi)).slice(0, 6).join(' | ') || '-');
  console.log('   data post/nume:', uniq(tagsOf(mv.body, /data-(?:post|nume|type)=["'][^"']+["']/gi)).slice(0, 8).join(' | ') || '-');
  console.log('   ep links:', uniq(tagsOf(mv.body, /href=["']([^"']*\/(?:episodes|tvshows|movies)\/[^"']*)["']/gi)).slice(0, 8).join(' | ') || '-');

  const ep2 = 'https://doramaslat.com/episodes/goblin-el-solitario-ser-inmortal-doramas-latino-1x1/';
  const g = await page('https://doramaslat.com/tvshows/goblin-el-solitario-ser-inmortal-doramas-latino/');
  console.log('\n  goblin ficha ep links:', uniq(tagsOf(g.body, /href=["']([^"']*\/episodes\/[^"']*)["']/gi)).slice(0, 5).join(' | ') || '-');
  console.log('  goblin poster/title:', clip((/<title[^>]*>([\s\S]{0,120}?)<\/title>/i.exec(g.body) || [])[1], 120));
  const e1 = await page(ep2);
  console.log(`  ${ep2} -> ${e1.status}`);

  console.log('\nDONE');
})();
