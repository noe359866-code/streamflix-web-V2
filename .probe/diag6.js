/* Sexto diagnóstico: API del mirror de VOE y endpoints de Byse. */
'use strict';

const brief = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function get(url, ref, extra) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*', Referer: ref || url, ...(extra || {}) } });
    const t = await r.text();
    return { status: r.status, body: t, url: r.url };
  } catch (e) {
    return { status: 0, body: `ERR ${e.message}`, url };
  }
}

(async () => {
  console.log('== voe mirror ==');
  const voe = 'https://voe.sx/e/svuuza1e9vsm';
  const p0 = await get(voe, 'https://api.cinehdplus.org/');
  const m = /window\.location\.href\s*=\s*['"]([^'"]+)['"]/i.exec(p0.body || '');
  const mirror = m ? m[1] : '';
  console.log('  mirror:', mirror);
  if (mirror) {
    const p = await get(mirror, voe);
    const body = p.body || '';
    console.log(`  ${p.status} len=${body.length}`);
    const apis = [...new Set([...body.matchAll(/["'`](\/api\/[^"'`]{2,90})["'`]/g)].map((x) => x[1]))];
    console.log('  /api/:', apis.slice(0, 8).join(' | '));
    const fetches = [...new Set([...body.matchAll(/fetch\(\s*["'`]([^"'`]{4,120})["'`]/g)].map((x) => x[1]))];
    console.log('  fetch:', fetches.slice(0, 8).join(' | '));
    const scripts = [...new Set([...body.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((x) => x[1]))];
    console.log('  scripts:', scripts.slice(0, 6).join(' | '));
    const json = /window\.__[A-Z_]+__\s*=\s*(\{[\s\S]{0,400})/.exec(body);
    console.log('  window data:', json ? brief(json[1], 200) : 'no');
    console.log('  ctx:', brief(body.slice(body.indexOf('<body')), 300));
  }

  console.log('\n== byse endpoints ==');
  const BY = 'https://byseraguci.com';
  const E = `${BY}/e/tse927kxyjui/AFSDUM-18LA_2.mp4`;
  const tries = [
    ['GET', `${BY}/api/videos/tse927kxyjui/embed/playback`],
    ['POST', `${BY}/api/videos/tse927kxyjui/embed/playback`],
    ['GET', `${BY}/api/videos/tse927kxyjui/sources`],
    ['GET', `${BY}/api/videos/tse927kxyjui/stream`],
    ['GET', `${BY}/api/videos/tse927kxyjui/hls`],
    ['GET', `${BY}/api/videos/tse927kxyjui/playback`],
    ['GET', `${BY}/api/videos/tse927kxyjui/manifest`],
  ];
  for (const [method, url] of tries) {
    try {
      const r = await fetch(url, {
        method,
        headers: {
          'User-Agent': UA, Accept: 'application/json', Referer: E,
          'X-Embed-Parent': E, 'Content-Type': 'application/json',
        },
        body: method === 'POST' ? '{}' : undefined,
        redirect: 'manual',
      });
      const t = await r.text();
      const loc = r.headers.get('location') || '';
      console.log(`  ${method} ${url.replace(BY, '')} -> ${r.status} ${loc ? `loc=${loc}` : ''} ${brief(t, 180)}`);
    } catch (e) {
      console.log(`  ${method} ${url.replace(BY, '')} -> ERR ${e.message}`);
    }
  }

  console.log('\nDONE');
})();
