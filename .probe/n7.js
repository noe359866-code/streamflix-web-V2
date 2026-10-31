/* Sonda 7: /gStream de utelevision y API de reproductor de princess. */
'use strict';

const { getPageFallback, postForm } = require('../stremio-kdramahls/lib/http');
const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const clip = (s, n = 600) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniq = (a) => [...new Set(a)];

async function page(url, opts = {}) {
  try {
    const p = await getPageFallback(url, { timeoutMs: opts.timeout || 20000 });
    return { ...p, ok: true };
  } catch (e) {
    return { url, body: '', status: 0, ok: false, error: e.message };
  }
}

async function raw(url, opts = {}) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*; q=0.01',
        Referer: opts.referer || url,
      },
      signal: AbortSignal.timeout(opts.timeout || 15000),
    });
    return { status: r.status, body: await r.text(), url: r.url };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  }
}

function around(html, needle, before = 150, after = 500, max = 3) {
  const s = String(html);
  const out = [];
  let i = -1;
  while (out.length < max && (i = s.indexOf(needle, i + 1)) >= 0) {
    out.push(clip(s.slice(Math.max(0, i - before), i + after), before + after));
  }
  return out;
}

async function resolve(urls, referer) {
  const list = uniq(urls.filter(Boolean));
  if (!list.length) return 'sin embeds';
  const out = await resolveEmbedList(list.slice(0, 6).map((url) => ({ url })), { referer, probe: true, budgetMs: 25000 });
  return `HLS ${out.length} · ${out.slice(0, 4).map((x) => `${x.quality} ${clip(x.url, 90)}`).join(' | ')}`;
}

(async () => {
  console.log(`\n${'='.repeat(72)}\n## utelevision /gStream`);
  const idFull = 'stream1|movie|imdb:tt0113243';
  const combos = [
    `id=stream1&movie=${encodeURIComponent(idFull)}`,
    `id=${encodeURIComponent(idFull)}&movie=stream1`,
    `id=${encodeURIComponent(idFull)}&movie=${encodeURIComponent(idFull)}`,
  ];
  const links = [];
  for (const q of combos) {
    const r = await raw(`https://utelevision.to/gStream?${q}&is_init=false&captcha=`);
    console.log(`\n  ${q}\n   -> ${r.status} ${clip(r.body, 400)}`);
    try {
      const j = JSON.parse(r.body);
      const link = j && j.data && j.data.link;
      if (link) links.push(link);
    } catch (_) { /* nada */ }
  }
  for (const s of ['stream2', 'stream3', 'stream4', 'stream5']) {
    const q = `id=${s}&movie=${encodeURIComponent(`${s}|movie|imdb:tt0113243`)}&is_init=false&captcha=`;
    const r = await raw(`https://utelevision.to/gStream?${q}`);
    let link = '';
    try { link = JSON.parse(r.body).data.link || ''; } catch (_) { /* nada */ }
    console.log(`  ${s} -> ${r.status} ${link || clip(r.body, 160)}`);
    if (link) links.push(link);
  }
  console.log('\n  links:', links.join(' | ') || '-');
  console.log('  resolve:', await resolve(links, 'https://utelevision.to/movie/hackers-1995'));
  // episodio
  const epQ = `id=stream1&movie=${encodeURIComponent('stream1|tv|gomorra-la-serie-2014|S01E01')}`;
  const epR = await raw(`https://utelevision.to/gStream?${epQ}&is_init=false&captcha=`);
  console.log('\n  episodio id:', clip(epR.body, 300));

  console.log(`\n${'='.repeat(72)}\n## princess detail.js`);
  const dj = await page('https://www.doramasprincess.com/app/theme/assets/js/detail.js?v=1.0.1');
  const d = String(dj.body);
  console.log('  detail.js', dj.status, 'len', d.length);
  for (const kw of ['data-embed', 'ajax', '/api', 'player', 'embedUrl', 'source']) {
    for (const c of around(d, kw, 160, 420, 3)) console.log(`   [${kw}]`, c);
  }
  console.log('\n  pruebas de endpoint con data-embed=26773:');
  for (const u of [
    'https://www.doramasprincess.com/api/embed/26773',
    'https://www.doramasprincess.com/api/player/26773',
    'https://www.doramasprincess.com/embed/26773',
    'https://www.doramasprincess.com/player/26773',
    'https://www.doramasprincess.com/ajax/embed?id=26773',
  ]) {
    const r = await page(u);
    console.log(`   ${u} -> ${r.status} len=${String(r.body).length} ${clip(r.body, 160)}`);
  }
  for (const act of ['get_embed', 'embed', 'player', 'get_player']) {
    try {
      const r = await postForm('https://www.doramasprincess.com/ajax/embed', { id: '26773', action: act }, { referer: 'https://www.doramasprincess.com/serie/the-double-582-1-season-1-episode' });
      console.log(`   POST ajax/embed ${act} -> ${r.status} ${clip(r.body, 200)}`);
    } catch (e) {
      console.log(`   POST ajax/embed ${act} -> error ${e.message}`);
    }
  }

  console.log('\nDONE');
})();
