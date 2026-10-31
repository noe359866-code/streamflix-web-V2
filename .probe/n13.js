/* Sonda 13: reproductor del episodio de animeyt. */
'use strict';

const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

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

function around(html, needle, before = 160, after = 500, max = 3) {
  const s = String(html);
  const out = [];
  let i = -1;
  while (out.length < max && (i = s.indexOf(needle, i + 1)) >= 0) out.push(clip(s.slice(Math.max(0, i - before), i + after), before + after));
  return out;
}

(async () => {
  const ep = 'https://animeyt.cc/107474/anime/one-piece-capitulo-1159/';
  const f = await viaJina(ep);
  const h = String(f.body);
  console.log(`\n## ${ep} -> ${f.status} len=${h.length}`);
  console.log('  data:', uniq((h.match(/data-[a-z-]+=["'][^"']{2,140}["']/gi) || [])).filter((x) => /ep|post|id|slug|url|player|video|source|server/i.test(x)).slice(0, 20).join(' | ') || '-');
  console.log('  iframes:', uniq((h.match(/<iframe\b[^>]*>/gi) || [])).slice(0, 5).map((x) => clip(x, 300)).join(' | ') || '-');
  console.log('  m3u8:', uniq((h.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/gi) || [])).slice(0, 4).join(' | ') || '-');
  for (const kw of ['player', 'servidor', 'Reproducir', 'video', 'aniyt/v1', 'frame']) {
    for (const c of around(h, kw, 160, 450, 2)) console.log(`   [${kw}]`, c);
  }
  const urls = uniq([
    ...(h.match(/<iframe[^>]+src=["']([^"']+)/gi) || []).map((x) => (/src=["']([^"']+)/i.exec(x) || [])[1]),
    ...(h.match(/(?:https?:)?\/\/[^"'\s<>]+(?:embed|player|\/e\/|\/v\/)[^"'\s<>]*/gi) || []),
  ].filter(Boolean).map((u) => (u.startsWith('//') ? `https:${u}` : u)));
  console.log('  candidatos:', urls.slice(0, 8).join(' | ') || '-');
  if (urls.length) {
    const out = await resolveEmbedList(urls.slice(0, 6).map((url) => ({ url })), { referer: ep, probe: true, budgetMs: 28000 });
    console.log('  resolve: HLS', out.length, out.slice(0, 4).map((x) => `${x.quality} ${clip(x.url, 90)}`).join(' | '));
    console.log('  diag:', clip(JSON.stringify(out.diag), 700));
  }
  await sleep(4000);
  const api = await viaJina('https://animeyt.cc/wp-json/aniyt/v1/anime-episode-browser?anime_id=107894&page=1');
  console.log('\n  episode-browser:', api.status, clip(api.body, 700));

  console.log('\nDONE');
})();
