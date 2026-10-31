'use strict';

/**
 * Diagnóstico 3:
 *  - Latanime sin haber tocado /buscar (ficha + episodio + resolvers reales).
 *  - endpoints de playback de los hosts de InfinityAnime.
 *  - reproductor propio de Latanime.
 */

const fs = require('fs');
const { getPage } = require('../stremio-kdramahls/lib/http');
const { resolveEmbed, resolveEmbedList } = require('../stremio-kdramahls/lib/resolvers');
const anime = require('../stremio-kdramahls/lib/anime');

const out = [];

function clip(s, n = 400) {
  return String(s || '').replace(/\s+/g, ' ').slice(0, n);
}

async function get(name, url, referer) {
  const row = { name, url };
  try {
    const p = await getPage(url, { referer, timeoutMs: 20000 });
    row.status = p.status;
    row.len = p.body.length;
    row.first = clip(p.body, 300);
    row.m3u8 = (p.body.match(/https?:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/g) || []).slice(0, 3);
    row.mp4 = (p.body.match(/https?:\/\/[^"'\\\s]+\.mp4[^"'\\\s]*/g) || []).slice(0, 3);
    row.packer = (p.body.match(/eval\(function\(p,a,c,k,e,d\)/g) || []).length;
    return p;
  } catch (e) {
    row.error = e.message;
    row.status = e.status;
    return null;
  } finally {
    out.push(row);
  }
}

(async () => {
  // ---------- Latanime: primero lo que sí funciona ----------
  await get('LAT ficha', 'https://latanime.org/anime/black-clover-latino', 'https://latanime.org/');
  const epPage = await get('LAT episodio', 'https://latanime.org/ver/black-clover-latino-episodio-1', 'https://latanime.org/anime/black-clover-latino');

  if (epPage) {
    const parsed = anime.latParseEpisode(epPage.body);
    out.push({ name: 'LAT embeds', embeds: parsed.embeds, proxy: parsed.proxy });
    const resolved = await resolveEmbedList(
      parsed.embeds.map((e) => ({ url: e.url, server: e.server, referer: epPage.url })),
      { referer: epPage.url, concurrency: 3, budgetMs: 25000 }
    );
    out.push({
      name: 'LAT resolve',
      count: resolved.length,
      items: resolved.map((r) => ({ url: r.url.slice(0, 140), quality: r.quality, server: r.server })),
      diag: (resolved.diag && resolved.diag.embeds || []).map((e) => ({ host: e.host, kind: e.kind, ok: e.ok, reason: e.reason, status: e.status, ms: e.ms })),
    });

    // Reproductor propio del sitio (proxy)
    if (parsed.proxy && parsed.embeds[0]) {
      const proxyUrl = `${parsed.proxy}${encodeURIComponent(parsed.embeds[0].url)}`;
      const proxied = await get('LAT reproductor', proxyUrl, epPage.url);
      if (proxied) {
        const inner = await resolveEmbed(proxyUrl, { referer: epPage.url });
        out.push({ name: 'LAT reproductor resolve', hit: inner ? { url: inner.url.slice(0, 140), server: inner.server } : null });
      }
    }
  }

  // ¿el buscador rompe el host? se prueba al final
  await get('LAT buscar (último)', 'https://latanime.org/buscar?q=black+clover', 'https://latanime.org/');
  await get('LAT ficha post-403', 'https://latanime.org/anime/black-clover-latino', 'https://latanime.org/');

  // ---------- byseraguci (byse) ----------
  const byseId = 'iwyc8pami63f';
  await get('BYSE playback', `https://byseraguci.com/api/videos/${byseId}/embed/playback`, `https://byseraguci.com/e/${byseId}`);
  await get('BYSE playback2', `https://byseraguci.com/api/videos/${byseId}/playback`, `https://byseraguci.com/e/${byseId}`);
  await get('BYSE embed', `https://byseraguci.com/api/videos/${byseId}/embed`, `https://byseraguci.com/e/${byseId}`);
  await get('BYSE meta', `https://byseraguci.com/api/videos/${byseId}/`, `https://byseraguci.com/e/${byseId}`);

  // ---------- vidara ----------
  const vp = await get('VIDARA page', 'https://vidara.so/e/if12iyKLfAjFy', 'https://infinityanime.net/');
  if (vp) {
    const idx = vp.body.indexOf('/api/stream');
    out.push({ name: 'VIDARA /api/stream ctx', ctx: clip(vp.body.slice(Math.max(0, idx - 300), idx + 300), 600) });
    const mirror = (/MIRROR\s*=\s*['"]([^'"]+)['"]/.exec(vp.body) || [])[1];
    out.push({ name: 'VIDARA mirror', mirror: mirror || null });
    if (mirror) await get('VIDARA mirror page', mirror, 'https://vidara.so/');
  }

  // ---------- abyss ----------
  await get('ABYSS page', 'https://play.abyssplayer.com/OHoKjKvSU', 'https://infinityanime.net/');

  // ---------- AnimeJara player: hosts reales ----------
  const pl = await get('AJ player', 'https://multiplayer.streamhj.top/player/multiplayer/embed1.php?idanime=2087&idcapitulo=1', 'https://animejara.com/');
  if (pl) {
    const hosts = [...pl.body.matchAll(/playVideo\(\s*&quot;([^&]+)&quot;/g)].map((m) => m[1]);
    out.push({ name: 'AJ player hosts', hosts: hosts.slice(0, 10) });
  }

  fs.writeFileSync(process.argv[2] || '/tmp/live3.json', JSON.stringify(out, null, 1));
})().catch((e) => {
  fs.writeFileSync(process.argv[2] || '/tmp/live3.json', JSON.stringify({ fatal: e.message, out }, null, 1));
});
