/* Sonda 1: reconocimiento de animeyt.cc, utelevision.to, doramasprincess y doramaslat. */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SITES = [
  { key: 'animeyt', base: 'https://animeyt.cc' },
  { key: 'utelevision', base: 'https://utelevision.to' },
  { key: 'princess', base: 'https://www.doramasprincess.com' },
  { key: 'lat', base: 'https://doramaslat.com' },
];

async function get(url, opts = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(opts.timeout || 15000),
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.6',
      },
    });
    const body = await r.text();
    return { url: r.url, status: r.status, body, ms: Date.now() - t0 };
  } catch (e) {
    return { url, status: 0, error: e.message, body: '', ms: Date.now() - t0 };
  }
}

const clip = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const locs = (xml) => [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);

function hrefStats(html, base) {
  const seen = new Map();
  for (const m of String(html).matchAll(/href=["']([^"']+)["']/gi)) {
    let u;
    try {
      u = new URL(m[1], base);
    } catch {
      continue;
    }
    if (u.host !== new URL(base).host) continue;
    const parts = u.pathname.split('/').filter(Boolean);
    const key = parts.length ? `/${parts[0]}${parts.length > 1 ? '/…' : ''}` : '/';
    const cur = seen.get(key) || { n: 0, ex: u.pathname };
    cur.n += 1;
    seen.set(key, cur);
  }
  return [...seen.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 14)
    .map(([k, v]) => `${k}×${v.n} (${v.ex.slice(0, 60)})`);
}

const HOSTS = ['ok.ru', 'filemoon', 'dood.', 'streamwish', 'vimeos', 'voe.', 'streamtape', 'mixdrop',
  'mp4upload', 'byseraguci', 'iplayerhls', 'waaw', 'vpge', 'm3u8', 'hls', 'cubeembed', 'vidhide',
  'streamhg', 'luluvdo', 'uqload', 'voe.sx'];

function tech(html) {
  const s = String(html);
  const out = [];
  if (/wp-content/i.test(s)) out.push('wordpress');
  if (__NEXT_DATA__()) out.push('next');
  if (/__NUXT__/i.test(s)) out.push('nuxt');
  if (/livewire/i.test(s)) out.push('livewire');
  if (/dooplay/i.test(s)) out.push('dooplay');
  if (/dramastream|theme-/i.test(s)) out.push('tema?');
  return out;
  function __NEXT_DATA__() { return /__NEXT_DATA__|_next\/static/i.test(s); }
}

function hostMentions(html) {
  const s = String(html).toLowerCase();
  return HOSTS.filter((h) => s.includes(h)).map((h) => `${h}×${s.split(h).length - 1}`);
}

(async () => {
  for (const site of SITES) {
    console.log(`\n${'='.repeat(70)}\n## ${site.key} ${site.base}`);
    const [robots, sitemap, home, wp] = await Promise.all([
      get(`${site.base}/robots.txt`),
      get(`${site.base}/sitemap.xml`),
      get(`${site.base}/`),
      get(`${site.base}/wp-json/`),
    ]);

    console.log(`\nrobots ${robots.status} ${robots.ms}ms: ${clip(robots.body, 400)}`);

    const sm = locs(sitemap.body);
    console.log(`\nsitemap ${sitemap.status} ${sitemap.ms}ms locs=${sm.length}`);
    for (const u of sm.slice(0, 25)) console.log('  ', u);
    if (!sm.length) console.log('  ', clip(sitemap.body, 300));

    const title = (/<title[^>]*>([\s\S]{0,160}?)<\/title>/i.exec(home.body) || [])[1];
    console.log(`\nhome ${home.status} ${home.ms}ms len=${home.body.length} url=${home.url}`);
    console.log('  title:', clip(title, 160));
    console.log('  tech:', tech(home.body).join(',') || '-');
    console.log('  hosts:', hostMentions(home.body).join(' ') || '-');
    console.log('  rutas:');
    for (const l of hrefStats(home.body, home.url)) console.log('   ', l);

    const gen = (/<meta name="generator" content="([^"]+)"/i.exec(home.body) || [])[1];
    if (gen) console.log('  generator:', gen);

    const ns = (() => { try { return Object.keys(JSON.parse(wp.body).namespaces || {}); } catch { return null; } })();
    console.log(`\nwp-json ${wp.status} ms=${wp.ms} rutas=${(() => { try { return (JSON.parse(wp.body).routes || []).length; } catch { return 0; } })()}`);
    if (ns) console.log('  namespaces:', ns.join(','));
  }
  console.log('\nDONE');
})();
