/* Sonda 6: reproductor de utelevision, player de princess y episodios de animeyt. */
'use strict';

const { getPageFallback } = require('../stremio-kdramahls/lib/http');

const clip = (s, n = 600) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];
const tagsOf = (s, re) => [...String(s).matchAll(re)].map((m) => m[0]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function page(url, opts = {}) {
  try {
    const p = await getPageFallback(url, { timeoutMs: opts.timeout || 20000 });
    return { ...p, ok: true };
  } catch (e) {
    return { url, body: '', status: 0, ok: false, error: e.message };
  }
}

function around(html, needle, before = 200, after = 600, max = 3) {
  const s = String(html);
  const out = [];
  let i = -1;
  while (out.length < max && (i = s.indexOf(needle, i + 1)) >= 0) {
    out.push(clip(s.slice(Math.max(0, i - before), i + after), before + after));
  }
  return out;
}

(async () => {
  // ------------------------------------------------------------ utelevision
  console.log(`\n${'='.repeat(72)}\n## utelevision mPlayer (cuerpo completo)`);
  const mp = await page('https://utelevision.to/mPlayer?movieid=hackers-1995&stream=stream1');
  console.log('status', mp.status, 'len', String(mp.body).length);
  console.log(String(mp.body).replace(/\s+/g, ' ').slice(0, 4000));
  console.log('\n  --- player.min.js');
  const pj = await page('https://utelevision.to/style/player/player.min.js?v=1.2');
  const pjs = String(pj.body);
  console.log('  len', pjs.length);
  for (const kw of ['file:', 'source', 'm3u8', 'ajax', 'src', 'stream']) {
    for (const c of around(pjs, kw, 120, 260, 2)) console.log(`   [${kw}]`, c);
  }

  // --------------------------------------------------------------- princess
  console.log(`\n${'='.repeat(72)}\n## princess episode player`);
  const ep = await page('https://www.doramasprincess.com/serie/the-double-582-1-season-1-episode');
  const h = String(ep.body);
  console.log('  len', h.length, 'status', ep.status);
  for (const kw of ['ggplay', 'WatchAction', 'id="player', 'video-js', 'data-id="5', 'embed']) {
    for (const c of around(h, kw, 150, 500, 2)) console.log(`   [${kw}]`, c);
  }
  console.log('  hrefs episode:', uniq(tagsOf(h, /href=["'][^"']*-season-[^"']*["']/gi)).slice(0, 8).join(' | '));
  console.log('  iframes texto:', uniq((h.match(/iframe[^<]{0,200}/gi) || [])).slice(0, 5).join(' | ') || '-');
  const appjs = await page('https://www.doramasprincess.com/app/theme/assets/js/app.js');
  console.log('\n  app.js', appjs.status, 'len', String(appjs.body).length);
  for (const kw of ['ggplay', 'player', '/api/', 'episode']) {
    for (const c of around(appjs.body, kw, 120, 260, 2)) console.log(`   [${kw}]`, c);
  }
  const scripts = uniq(tagsOf(h, /<script[^>]+src=["']([^"']+)["']/gi).map((x) => x));
  console.log('  todos los scripts:', scripts.join(' | '));

  // ---------------------------------------------------------------- animeyt
  console.log(`\n${'='.repeat(72)}\n## animeyt (con pausa)`);
  await sleep(30000);
  const api = await page('https://animeyt.cc/wp-json/aniyt/v1/catalog/search?q=naruto', { timeout: 30000 });
  console.log('  api', api.status, api.ok ? '' : api.error, 'via', api.via || 'directo', 'len', String(api.body).length);
  console.log('  ', clip(api.body, 900));
  await sleep(15000);
  const det = await page('https://animeyt.cc/tv/naruto/', { timeout: 30000 });
  const dh = String(det.body);
  console.log('\n  ficha', det.status, det.ok ? '' : det.error, 'via', det.via || 'directo', 'len', dh.length);
  console.log('  hrefs:', uniq((dh.match(/href="([^"]+)"/g) || [])).filter((x) => /naruto|\/ver\/|\/tv\//i.test(x)).slice(0, 20).join(' | ') || '-');
  for (const kw of ['episodio', 'episode', 'player', 'iframe', 'data-ep']) {
    for (const c of around(dh, kw, 150, 400, 2)) console.log(`   [${kw}]`, c);
  }

  console.log('\nDONE');
})();
