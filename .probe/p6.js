/* Sonda 6: episodios de cv3, markup de buscadores y última revisión de compucalitv. */
'use strict';

const { resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function get(url, ref) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.5',
        ...(ref ? { Referer: ref } : {}),
      },
      redirect: 'follow',
    });
    return { status: r.status, body: await r.text(), url: r.url };
  } catch (e) {
    return { status: 0, body: `ERR ${e.message}`, url };
  }
}

const brief = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const uniq = (a) => [...new Set(a)];

function parsePlayer(b) {
  const servers = {};
  const sm = /servers\s*=\s*\{([\s\S]{0,600}?)\}/.exec(b);
  if (sm) for (const m of sm[1].matchAll(/(\d+)\s*:\s*['"]([^'"]+)['"]/g)) servers[m[1]] = m[2];
  const km = /key\s*=\s*((?:['"][^'"]*['"]\s*\+?\s*)+)/.exec(b);
  const key = km ? [...km[1].matchAll(/['"]([^'"]*)['"]/g)].map((m) => m[1]).join('') : '';
  return { servers, key };
}

function decode(token, servers, key) {
  const prefix = servers[token[0]];
  if (!prefix) return '';
  const dec = Buffer.from(token.slice(1), 'base64').toString('latin1');
  let out = '';
  for (let i = 0; i < dec.length; i += 1) out += String.fromCharCode(dec.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  return prefix + out;
}

(async () => {
  console.log('== cv3: episodio 3x1 ==');
  const epUrl = 'https://cuevana3c.pro/serie/la-casa-del-dragon/episodio-3x1';
  const e = await get(epUrl, 'https://cuevana3c.pro/');
  const toks = uniq([...e.body.matchAll(/\?token=([A-Za-z0-9_-]+)/g)].map((m) => m[1]));
  const host = uniq([...e.body.matchAll(/https:\/\/([a-z0-9.-]+\.cuevana3c\.pro)\/\?token=/g)].map((m) => m[1]))[0];
  console.log(`  ${e.status} len=${e.body.length} tokens=${toks.length} host=${host}`);
  if (toks.length && host) {
    const tp = await get(`https://${host}/?token=${toks[0]}`, epUrl);
    const { servers, key } = parsePlayer(tp.body);
    console.log('  servers:', JSON.stringify(servers), 'key:', key);
    const urls = toks.map((t) => decode(t, servers, key)).filter(Boolean);
    console.log('  urls:', urls.slice(0, 3).map((u) => brief(u, 100)).join(' | '));
    const list = await resolveEmbedList(urls.map((u) => ({ url: u })), { referer: epUrl, concurrency: 3, budgetMs: 25000 });
    console.log('  HLS:', list.length, list.map((r) => `${r.quality} ${brief(r.url, 90)}`).join(' | '));
  }

  console.log('\n== cv3: markup del buscador ==');
  const ex = await get('https://cuevana3c.pro/explorar?s=venom', 'https://cuevana3c.pro/');
  const i = ex.body.indexOf('/pelicula/venom-habra-matanza');
  console.log('  ctx:', brief(ex.body.slice(Math.max(0, i - 900), i + 300), 1200));
  const ser = await get('https://cuevana3c.pro/explorar?s=casa', 'https://cuevana3c.pro/');
  const series = uniq([...ser.body.matchAll(/href="[^"]*\/serie\/[^"]+"/g)].map((m) => m[0])).slice(0, 5);
  console.log('  series en búsqueda:', series.join(' | '));

  console.log('\n== vpu: markup del buscador ==');
  const s = await get('https://verpeliculasultra.com/index.php?do=search&subaction=search&story=venom', 'https://verpeliculasultra.com/');
  console.log('  dle-content:', /id="dle-content"/.test(s.body), 'shortstory:', (s.body.match(/shortstory/g) || []).length);
  const j = s.body.indexOf('4763-venom-el-ultimo-baile');
  console.log('  ctx:', brief(s.body.slice(Math.max(0, j - 700), j + 400), 1100));

  console.log('\n== cctv: última revisión ==');
  const c = await get('https://compucalitv.lol/peliculas/street-fighter-2026-hdts-1080p-latino-digital/', 'https://compucalitv.lol/');
  const cb = c.body || '';
  console.log('  ps_player:', (cb.match(/ps_player/g) || []).length, 'iframe:', (cb.match(/<iframe/gi) || []).length,
    '<video>:', (cb.match(/<video/gi) || []).length, '<source:', (cb.match(/<source/gi) || []).length);
  const pi = cb.indexOf('ps_player_modal');
  console.log('  modal:', brief(cb.slice(Math.max(0, pi - 300), pi + 900), 1200));
  const dl = uniq([...cb.matchAll(/href="(https:\/\/link\.compucalitv[^"]+)"/g)].map((m) => m[1]));
  console.log('  enlaces descarga:', dl.slice(0, 4).join(' | '));

  console.log('\nDONE');
})();
