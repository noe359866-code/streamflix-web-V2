'use strict';

/** Diagnóstico en vivo: Cloudflare de Latanime/AnimeJara y hosts de InfinityAnime. */

const fs = require('fs');
const { getPage } = require('../stremio-kdramahls/lib/http');
const { tryUnpack, collectM3u8 } = require('../stremio-kdramahls/lib/resolvers');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const out = [];

function brief(html) {
  const s = String(html || '');
  return {
    len: s.length,
    cloudflare: /just a moment|cf-challenge|__cf_chl/i.test(s),
    title: (/<title>([\s\S]{0,80}?)<\/title>/i.exec(s) || [])[1] || '',
    m3u8: (s.match(/https?:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/g) || []).slice(0, 3),
    packer: (s.match(/eval\(function\(p,a,c,k,e,d\)/g) || []).length,
    fileField: /"file"\s*:/.test(s),
    sources: /sources\s*:/.test(s),
    iframes: (s.match(/<iframe[^>]{0,180}/gi) || []).slice(0, 3),
    scripts: (s.match(/<script[^>]*src="([^"]+)"/gi) || []).slice(0, 5),
    apiHints: [...new Set((s.match(/\/api\/[a-z0-9/_.-]{2,60}/gi) || []))].slice(0, 6),
  };
}

async function probe(name, url, referer) {
  const row = { name, url };
  try {
    const p = await getPage(url, { referer, timeoutMs: 20000 });
    row.status = p.status;
    row.final = p.url;
    row.hasBody = p.body.length;
    row.info = brief(p.body);
    const unpacked = tryUnpack(p.body);
    if (unpacked && unpacked !== p.body) {
      row.unpacked = brief(unpacked);
    }
    row.first = p.body.replace(/\s+/g, ' ').slice(0, 220);
  } catch (e) {
    row.error = e.message;
    row.status = e.status;
    row.snippet = (e.snippet || '').slice(0, 120);
  }
  out.push(row);
}

(async () => {
  // ---------- Latanime ----------
  await probe('lat home', 'https://latanime.org/');
  await probe('lat animes letra B', 'https://latanime.org/animes?letra=B', 'https://latanime.org/');
  await probe('lat animes letra b', 'https://latanime.org/animes?letra=b', 'https://latanime.org/');
  await probe('lat emision', 'https://latanime.org/emision', 'https://latanime.org/');
  await probe('lat buscar', 'https://latanime.org/buscar?q=black+clover', 'https://latanime.org/');
  await probe('lat ficha', 'https://latanime.org/anime/black-clover-latino', 'https://latanime.org/');
  await probe('lat episodio', 'https://latanime.org/ver/black-clover-latino-episodio-1', 'https://latanime.org/anime/black-clover-latino');

  // ---------- AnimeJara ----------
  await probe('aj home', 'https://animejara.com/');
  await probe('aj catalogo', 'https://animejara.com/catalogo/?q=naruto', 'https://animejara.com/');
  await probe('aj ficha', 'https://animejara.com/anime/naruto/', 'https://animejara.com/');

  // ---------- hosts de InfinityAnime ----------
  await probe('ia byseraguci', 'https://byseraguci.com/e/iwyc8pami63f', 'https://infinityanime.net/');
  await probe('ia abyss', 'https://play.abyssplayer.com/OHoKjKvSU', 'https://infinityanime.net/');
  await probe('ia vidara', 'https://vidara.so/e/if12iyKLfAjFy', 'https://infinityanime.net/');
  await probe('ia byse api', 'https://byseraguci.com/api/videos/iwyc8pami63f/', 'https://byseraguci.com/e/iwyc8pami63f');
  await probe('ia byse details', 'https://byseraguci.com/api/videos/iwyc8pami63f/embed/details', 'https://byseraguci.com/e/iwyc8pami63f');

  // ---------- player intermedio de AnimeJara (si se puede alcanzar) ----------
  await probe('aj player', 'https://multiplayer.streamhj.top/player/multiplayer/embed1.php?idanime=2087&idcapitulo=1', 'https://animejara.com/');

  fs.writeFileSync(process.argv[2] || '/tmp/live2.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/live2.json', JSON.stringify({ fatal: e.message, out }, null, 1));
});
