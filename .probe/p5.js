/* Sonda 5: cifrado de cuevana3 completo, buscador y series; servidores nuevos de vpu. */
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

const brief = (s, n = 240) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const uniq = (a) => [...new Set(a)];

/** Replica el JS del reproductor de Cuevana3. */
function parsePlayer(b) {
  const servers = {};
  const sm = /servers\s*=\s*\{([\s\S]{0,600}?)\}/.exec(b);
  if (sm) {
    for (const m of sm[1].matchAll(/(\d+)\s*:\s*['"]([^'"]+)['"]/g)) servers[m[1]] = m[2];
  }
  const km = /key\s*=\s*((?:['"][^'"]*['"]\s*\+?\s*)+)/.exec(b);
  const key = km ? [...km[1].matchAll(/['"]([^'"]*)['"]/g)].map((m) => m[1]).join('') : '';
  return { servers, key };
}

function decodeToken(token, servers, key) {
  try {
    const id = token[0];
    const prefix = servers[id];
    if (!prefix) return '';
    const dec = Buffer.from(token.slice(1), 'base64').toString('latin1');
    let out = '';
    for (let i = 0; i < dec.length; i += 1) {
      out += String.fromCharCode(dec.charCodeAt(i) ^ key.charCodeAt(i % key.length));
    }
    return prefix + out;
  } catch (e) {
    return `ERR ${e.message}`;
  }
}

(async () => {
  // ------------------------------------------------------------ vpu hosts nuevos
  console.log('== vpu: ficha Venom 3 ==');
  const d2 = await get('https://verpeliculasultra.com/accion/4763-venom-el-ultimo-baile.html', 'https://verpeliculasultra.com/');
  const srcs = uniq([...d2.body.matchAll(/data-src="(https?:[^"]+)"/g)].map((m) => m[1]));
  const list2 = await resolveEmbedList(srcs.map((u) => ({ url: u })), {
    referer: 'https://verpeliculasultra.com/accion/4763-venom-el-ultimo-baile.html',
    concurrency: 3,
    budgetMs: 25000,
  });
  console.log('  HLS:', list2.length);
  for (const r of list2) console.log(`   · ${r.quality || '?'} ${brief(r.url, 130)}`);
  console.log('  diag:', brief(JSON.stringify(list2.diag), 600));

  // ------------------------------------------------------------- cuevana3 ficha
  console.log('\n== cv3: tokens descifrados ==');
  const ficha = 'https://cuevana3c.pro/pelicula/spider-man-un-nuevo-dia';
  const v = await get(ficha, 'https://cuevana3c.pro/');
  const tokens = uniq([...v.body.matchAll(/\?token=([A-Za-z0-9_-]+)/g)].map((m) => m[1]));
  const tokenUrl = `https://${uniq([...v.body.matchAll(/https:\/\/([a-z0-9.-]+\.cuevana3c\.pro)\/\?token=/g)].map((m) => m[1]))[0]}/?token=${tokens[0]}`;
  const tp = await get(tokenUrl, ficha);
  const { servers, key } = parsePlayer(tp.body);
  console.log('  servidores:', JSON.stringify(servers));
  console.log('  key:', key);
  const urls = tokens.map((t) => decodeToken(t, servers, key)).filter(Boolean);
  urls.slice(0, 4).forEach((u) => console.log('   →', brief(u, 130)));
  const list3 = await resolveEmbedList(urls.map((u) => ({ url: u })), {
    referer: tokenUrl, concurrency: 3, budgetMs: 25000,
  });
  console.log('  HLS:', list3.length);
  for (const r of list3) console.log(`   · ${r.quality || '?'} ${brief(r.url, 130)}`);
  console.log('  diag:', brief(JSON.stringify(list3.diag), 500));

  // ------------------------------------------------------------ cuevana3 buscar
  console.log('\n== cv3: /explorar?s= ==');
  const ex = await get('https://cuevana3c.pro/explorar?s=venom', 'https://cuevana3c.pro/');
  const exb = ex.body || '';
  console.log(`  ${ex.status} len=${exb.length} menciones venom=${(exb.match(/venom/gi) || []).length}`);
  const hrefs = uniq([...exb.matchAll(/href\s*=\s*["']?([^"'\s>]+)["'\s>]/g)].map((m) => m[1]))
    .filter((u) => /(pelicula|serie)/.test(u));
  console.log('  hrefs:', hrefs.slice(0, 8).join(' | '));
  const i = exb.toLowerCase().indexOf('venom');
  console.log('  ctx:', brief(exb.slice(Math.max(0, i - 400), i + 500), 900));

  // ------------------------------------------------------------- cuevana3 serie
  console.log('\n== cv3: serie ==');
  const s1 = await get('https://cuevana3c.pro/serie/la-casa-del-dragon', 'https://cuevana3c.pro/');
  const sb = s1.body || '';
  const links = uniq([...sb.matchAll(/href="([^"]*(?:temporada|episodio)[^"]*)"/g)].map((m) => m[1]));
  console.log(`  ${s1.status} len=${sb.length} enlaces=${links.length}`, links.slice(0, 6).join(' | '));
  const s2 = await get('https://cuevana3c.pro/serie/la-casa-del-dragon/temporada-3', 'https://cuevana3c.pro/');
  const b2 = s2.body || '';
  const l2 = uniq([...b2.matchAll(/href="([^"]*episodio[^"]*)"/g)].map((m) => m[1]));
  console.log(`  T3 ${s2.status} len=${b2.length} episodios=${l2.length}`, l2.slice(0, 6).join(' | '));
  const ep = l2[0] || '';
  console.log('  ejemplo episodio:', ep);
  if (ep) {
    const e = await get(`https://cuevana3c.pro${ep}`, 'https://cuevana3c.pro/');
    const et = uniq([...e.body.matchAll(/\?token=([A-Za-z0-9_-]+)/g)].map((m) => m[1]));
    console.log(`  episodio -> ${e.status} len=${e.body.length} tokens=${et.length}`);
    if (et.length) {
      const t2 = await get(`https://${uniq([...e.body.matchAll(/https:\/\/([a-z0-9.-]+\.cuevana3c\.pro)\/\?token=/g)].map((m) => m[1]))[0]}/?token=${et[0]}`, `https://cuevana3c.pro${ep}`);
      const p2 = parsePlayer(t2.body);
      console.log('   servidores:', JSON.stringify(p2.servers), 'key ok:', !!p2.key);
      const u = decodeToken(et[0], p2.servers, p2.key);
      console.log('   url:', brief(u, 130));
      const l = await resolveEmbedList([{ url: u }], { referer: `https://cuevana3c.pro${ep}`, budgetMs: 20000 });
      console.log('   HLS:', l.length, l.map((r) => `${r.quality} ${brief(r.url, 90)}`).join(' | '));
    }
  }

  console.log('\nDONE');
})();
