/* Sonda 4: verificación de vpu, descifrado del token de cuevana3 y series. */
'use strict';

const { resolveEmbed, resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function get(url, ref, accept) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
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

(async () => {
  // ------------------------------------------------------------- vpu verificación
  console.log('== vpu: resolver con verificación ==');
  const d = await get('https://verpeliculasultra.com/estrenos/734-venom.html', 'https://verpeliculasultra.com/');
  const srcs = uniq([...d.body.matchAll(/data-src="(https?:[^"]+)"/g)].map((m) => m[1]));
  const list = await resolveEmbedList(
    srcs.map((u) => ({ url: u, server: /waaw/i.test(u) ? 'Waaw' : 'StreamWish' })),
    { referer: 'https://verpeliculasultra.com/estrenos/734-venom.html', concurrency: 3, budgetMs: 25000 },
  );
  console.log('  HLS:', list.length);
  for (const r of list) console.log(`   · ${r.quality || '?'} ${r.server || ''} ${r.url}`);
  console.log('  diag:', JSON.stringify(list.diag).slice(0, 700));

  // otra ficha (patrón)
  const d2 = await get('https://verpeliculasultra.com/accion/4763-venom-el-ultimo-baile.html', 'https://verpeliculasultra.com/');
  const s2 = uniq([...d2.body.matchAll(/data-src="(https?:[^"]+)"/g)].map((m) => m[1]));
  const u2 = uniq([...d2.body.matchAll(/data-u="([^"]+)"/g)].map((m) => m[1]));
  console.log(`\n  ficha Venom 3: ${d2.status} servidores=${s2.length} data-u=${u2.length}`);
  console.log('   ', s2.slice(0, 6).map((u) => brief(u.replace(/^https?:\/\//, ''), 60)).join(' | '));

  // ------------------------------------------------------------- cv3 token decrypto
  console.log('\n== cv3: descifrar token ==');
  const v = await get('https://cuevana3c.pro/pelicula/spider-man-un-nuevo-dia', 'https://cuevana3c.pro/');
  const tokens = uniq([...v.body.matchAll(/https:\/\/[a-z0-9.-]+\.cuevana3c\.pro\/\?token=[A-Za-z0-9_-]+/g)].map((m) => m[0]));
  const rawTokens = (v.body.match(/\?token=([A-Za-z0-9_-]+)/g) || []).map((t) => t.slice(7));
  console.log('  tokens:', tokens.length, 'valores:', rawTokens.slice(0, 3).map((t) => brief(t, 40)).join(' | '));
  if (tokens[0]) {
    const t = await get(tokens[0], 'https://cuevana3c.pro/pelicula/spider-man-un-nuevo-dia');
    const b = t.body || '';
    const start = b.indexOf('window.onload');
    const end = b.indexOf('</script>', start);
    const js = b.slice(start, end > start ? end : start + 4000);
    console.log('  JS:', brief(js, 3000));

    const keyM = /['"]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})['"]/i.exec(b);
    const tokenM = /get\(['"]token['"]\)|searchParams\.get\(['"]token['"]\)/.test(js) ? rawTokens[0] : (rawTokens[0] || '');
    console.log('  key:', keyM ? keyM[1] : 'no', 'token:', brief(tokenM, 50));
    if (keyM && tokenM) {
      const key = keyM[1];
      const body = tokenM.slice(1); // el JS hace token.slice(1)
      const dec = Buffer.from(body, 'base64').toString('latin1');
      let out = '';
      for (let i = 0; i < dec.length; i++) {
        out += String.fromCharCode(dec.charCodeAt(i) ^ key.charCodeAt(i % key.length));
      }
      console.log('  descifrado:', brief(out, 300));
      const urls = uniq(out.match(/https?:\/\/[^\s"'<>]+/g) || []);
      console.log('  urls:', urls.slice(0, 3));
      if (urls[0]) {
        const r = await resolveEmbed(urls[0], { referer: tokens[0] }).catch((e) => ({ err: e.message }));
        console.log('  resolve:', r && r.url ? `${r.quality} ${r.url}` : (r && r.err) || 'null');
      }
    }
  }

  // ---------------------------------------------------------------- cv3 buscar
  console.log('\n== cv3: /explorar?s= ==');
  for (const q of ['/explorar?s=venom', '/explorar?s=spider']) {
    const r = await get(`https://cuevana3c.pro${q}`, 'https://cuevana3c.pro/');
    const cards = uniq([...r.body.matchAll(/href="\/(?:pelicula|serie)\/[^"]+"/g)].map((m) => m[0]));
    console.log(`  ${q} -> ${r.status} len=${r.body.length} tarjetas=${cards.length}`, cards.slice(0, 5).join(' | '));
  }

  // ---------------------------------------------------------------- cv3 serie
  console.log('\n== cv3: serie ==');
  const serie = await get('https://cuevana3c.pro/serie/la-casa-del-dragon', 'https://cuevana3c.pro/');
  const sb = serie.body || '';
  console.log(`  ${serie.status} len=${sb.length}`);
  const seasons = uniq([...sb.matchAll(/href="(\/serie\/[^"]+?\/temporada-\d+)"/g)].map((m) => m[1]));
  const eps = uniq([...sb.matchAll(/href="(\/serie\/[^"]+\/temporada-\d+\/episodio-\d+)"/g)].map((m) => m[1]));
  console.log('  temporadas:', seasons.slice(0, 6).join(' | '));
  console.log('  episodios:', eps.slice(0, 6).join(' | '));
  if (eps[0]) {
    const e = await get(`https://cuevana3c.pro${eps[0]}`, 'https://cuevana3c.pro/');
    const et = uniq([...e.body.matchAll(/\?token=([A-Za-z0-9_-]+)/g)].map((m) => m[0]));
    console.log(`  episodio ${eps[0]} -> ${e.status} tokens=${et.length}`);
  }
  const t3 = await get('https://cuevana3c.pro/serie/la-casa-del-dragon/temporada-3', 'https://cuevana3c.pro/');
  const e3 = uniq([...t3.body.matchAll(/href="(\/serie\/[^"]+\/temporada-\d+\/episodio-\d+)"/g)].map((m) => m[1]));
  console.log('  T3 ->', t3.status, 'eps:', e3.slice(0, 5).join(' | '));

  console.log('\nDONE');
})();
