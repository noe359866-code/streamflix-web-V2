#!/usr/bin/env node
/**
 * Comprobación del addon PUBLICADO en BeamUp.
 *
 *   npm run check:live
 *   BEAMUP_URL=https://otro-servidor npm run check:live
 *   node scripts/check-beamup.mjs --url=http://127.0.0.1:7000
 *
 * No prueba las webs de origen (eso es /debug): verifica que el despliegue
 * responde con el manifiesto correcto, que /health está vivo, que /extractor
 * y /extract siguen siendo neutros (incluido el caso sin red de FacilitoPlay)
 * y que los endpoints de Stremio devuelven streams reproducibles (un `.m3u8`,
 * un MP4 directo de FreePelis o un `externalUrl` https: el iframe de
 * FacilitoPlay o la ficha de FreePelis). También comprueba que `/relay`
 * rechaza tokens inválidos: el relay firmado no debe ser un proxy abierto.
 */
'use strict';

import { readFileSync } from 'node:fs';

const DEFAULT_URL = 'https://7e2a912be9c9-kdrama-hls.baby-beamup.club';
const arg = process.argv.slice(2).find(a => a.startsWith('--url='));
const base = String(process.env.BEAMUP_URL || (arg ? arg.slice(6) : DEFAULT_URL))
  .replace(/\/+$/, '');

// Hydra no muestra nombres de proveedores en ninguna superficie pública.
// Esta lista se usa para verificarlo en el addon PUBLICADO.
const PROVIDER_NAMES = [
  'DoramasYT', 'DoramasFlix', 'Doramasia', 'TuDorama', 'DoramaExpress',
  'DeTodoPelículas', 'DoramasPrincess', 'DoramasLat', 'Latanime', 'AnimeJara',
  'InfinityAnime', 'AnimeYT', 'LACartoons', 'Danimados', 'VerPelículasUltra',
  'Cuevana 3', 'PelisJuanita', 'LaMovie', 'Embed69', 'CineHax',
  'FacilitoPlay', 'FreePelis', 'MundoDonghua', 'Pelispedia', 'AnimeD23',
  'Vimeus', 'TukiPlay', 'VideoAPI', 'TONPlayer',
];
const leaks = text => PROVIDER_NAMES.filter(
  n => String(text || '').toLowerCase().includes(n.toLowerCase()));
// v3.10.1: el repo trae la configuración del proxy. Se usa SOLO para exigir
// que /health NO devuelva usuario/contraseña en claro; nunca se imprime aquí.
const PROXY_CONFIG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../proxy.config.json', import.meta.url), 'utf8'));
  } catch (_) {
    return null;
  }
})();
// Stremio acepta cualquier archivo de vídeo directo, no solo MP4.
const MEDIA_URL = /\.(?:m3u8|mp4|m4v|mkv|webm|avi|mov|mpg|mpeg|wmv|flv|3gp|ogv|m2ts)(?:[?#]|$)/i;

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(path, { timeout = 50000, text = false } = {}) {
  const url = `${base}${path}`;
  const started = Date.now();
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: { 'cache-control': 'no-cache' },
  });
  const body = text ? await res.text() : await res.json();
  return { url, status: res.status, body, ms: Date.now() - started };
}

const checks = [
  {
    name: 'manifiesto',
    run: () => get('/manifest.json', { timeout: 15000 }),
    validate: ({ status, body: m }) => status === 200
      && m.id === 'com.streamflix.hydra'
      && m.name === 'Hydra'
      && /\/logo\.png$/.test(m.logo || '')
      && !String(m.logo || '').includes('raw.githubusercontent.com')
      && leaks(`${m.name} ${m.description}`).length === 0
      && m.resources?.includes('stream')
      && !m.resources.includes('catalog')
      && m.types?.includes('movie') && m.types?.includes('series')
      && m.types?.includes('anime')
      && ['tt', 'kitsu', 'mal', 'tmdb'].every(p => m.idPrefixes?.includes(p)),
    detail: r => `v${r.body.version} · ${r.body.name} · ${r.body.types?.join(',')} · ${r.body.idPrefixes?.length || 0} prefijos`,
  },
  {
    name: 'logo',
    run: async () => {
      const started = Date.now();
      const res = await fetch(`${base}/logo.png`, {
        signal: AbortSignal.timeout(15000),
        headers: { 'cache-control': 'no-cache' },
      });
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const png = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50
        && bytes[2] === 0x4e && bytes[3] === 0x47;
      return { status: res.status, body: { size: bytes.length, png }, ms: Date.now() - started };
    },
    validate: ({ status, body }) => status === 200 && body.png && body.size > 1000,
    detail: r => `${r.body.size} bytes · ${r.body.png ? 'PNG' : 'no es PNG'}`,
  },
  {
    name: 'health',
    run: () => get(`/health?v=${Date.now()}`, { timeout: 15000 }),
    validate: ({ status, body: h }) => {
      const raw = JSON.stringify(h);
      return status === 200 && h.ok === true
        // v3.10.0: 31 fuentes registradas y activas por defecto. Si el scraper
        // se apaga a mano, los 4 players que solo darían iframes salen (27).
        // Con HYDRA_EMBEDS=1 también vuelven a contar (31).
        && h.sources === 31
        && h.availableSources === 31
        && h.activeSources === (h.scrapeEmbeds || h.embedsEnabled ? 31 : 27)
        && h.proxy && typeof h.proxy.enabled === 'boolean'
        && (!h.proxy.enabled || /\*\*\*:\*\*\*/.test(h.proxy.target || ''))
        && h.relay && typeof h.relay.enabled === 'boolean'
        && (!PROXY_CONFIG || (!raw.includes(PROXY_CONFIG.username)
          && !raw.includes(PROXY_CONFIG.password)))
        && leaks(raw).length === 0;
    },
    detail: r => `v${r.body.version} · uptime ${r.body.uptime}s · ${
      Array.isArray(r.body.sources) ? r.body.sources.length : (r.body.sources || 0)} fuentes (${r.body.activeSources ?? '?'} activas) · scraper ${r.body.scrapeEmbeds ? 'ON' : 'OFF'} · embeds ${r.body.embedsEnabled ? 'ON' : 'OFF'} · proxy ${r.body.proxy?.enabled ? `${r.body.proxy.kind}/${r.body.proxy.source}` : 'OFF'} · relay ${r.body.relay?.enabled ? 'ON' : 'OFF'} · base ${r.body.publicBase || '?'}`,
  },
  {
    name: 'normalización de IDs externos',
    run: () => get('/resolve?id=tt6751668&type=movie'),
    validate: ({ status, body }) => status === 200 && body.ok === true
      && body.normalized?.id === 'tt6751668',
    detail: r => `${r.body.normalized?.id || 'sin ID'} (${r.body.normalized?.type || '?'})`,
  },
  {
    name: 'landing / enlace de instalación',
    run: () => get('/', { timeout: 15000, text: true }),
    validate: ({ status, body: html }) => status === 200
      && html.includes(`${base}/manifest.json`)
      && html.includes('Hydra')
      && leaks(html).length === 0
      && !html.includes('https://7e2a912be9c9-kdrama-hls/manifest.json'),
    detail: r => `HTML ${r.body.length} bytes`,
  },
  {
    name: 'página /diagnostico',
    run: () => get('/diagnostico', { timeout: 15000, text: true }),
    validate: ({ status, body: html }) => status === 200
      && html.includes('Diagnóstico de Hydra')
      && html.includes('/health')
      && leaks(html).length === 0,
    detail: r => `HTML ${r.body.length} bytes`,
  },
  {
    name: 'página /extractor',
    run: () => get('/extractor', { timeout: 15000, text: true }),
    validate: ({ status, body: html }) => status === 200
      && html.includes('id="url"')
      && html.includes('HLS / MP4')
      && leaks(html).length === 0,
    detail: r => `HTML ${r.body.length} bytes`,
  },
  {
    name: 'extractor: enlace directo sin descargar nada',
    run: () => get(`/extract?url=${encodeURIComponent('https://cdn.test/hls/master.m3u8')}`),
    validate: ({ status, body: j }) => status === 200 && j.ok === true
      && j.hls?.length === 1
      && j.streams?.[0]?.url === 'https://cdn.test/hls/master.m3u8'
      && leaks(JSON.stringify(j)).length === 0,
    detail: r => `${r.body.hls?.length || 0} HLS`,
  },
  {
    name: 'extractor: FacilitoPlay no hace red y sigue neutro',
    run: () => get(`/extract?url=${encodeURIComponent('https://facilitoplay.com/e/pelicula/550')}`),
    validate: ({ status, body: j }) => status === 200 && j.ok === false
      && Array.isArray(j.streams) && j.streams.length === 0
      && JSON.stringify(j).includes('una fuente')
      && leaks(JSON.stringify(j)).length === 0,
    detail: r => `${(r.body.error || r.body.diag?.reason || 'sin enlaces').slice(0, 90)}`,
  },
  {
    name: 'relay: rechaza token inválido (no es proxy abierto)',
    run: () => get('/relay.m3u8?t=bad', { timeout: 15000, text: true }),
    validate: ({ status, body }) => status === 400
      && /token/i.test(String(body))
      && leaks(String(body)).length === 0,
    detail: r => `HTTP ${r.status} · ${String(r.body).slice(0, 40)}`,
  },
  {
    name: 'streams de película (tt6751668)',
    run: () => get('/stream/movie/tt6751668.json'),
    validate: ({ status, body: j }) => status === 200
      && Array.isArray(j.streams) && j.streams.length > 0
      && j.streams.every(s => MEDIA_URL.test(s.url || '') || /^https?:\/\//i.test(s.externalUrl || ''))
      && j.streams.every(s => s.name === 'Hydra' && leaks(`${s.title} ${s.description}`).length === 0),
    detail: r => `${r.body.streams?.length || 0} streams`,
  },
  {
    name: 'streams de serie (tt13433812:1:3)',
    run: () => get('/stream/series/tt13433812:1:3.json'),
    validate: ({ status, body: j }) => status === 200
      && Array.isArray(j.streams) && j.streams.length > 0
      && j.streams.every(s => MEDIA_URL.test(s.url || '') || /^https?:\/\//i.test(s.externalUrl || ''))
      && j.streams.every(s => s.name === 'Hydra' && leaks(`${s.title} ${s.description}`).length === 0),
    detail: r => `${r.body.streams?.length || 0} streams`,
  },
];

(async () => {
  console.log(`Comprobando ${base}\n`);
  let failed = 0;
  for (const check of checks) {
    const mark = '·';
    try {
      const result = await check.run();
      const ok = check.validate(result);
      console.log(`${ok ? '✅' : '❌'} ${check.name} ${mark} ${result.status} (${result.ms} ms) ${mark} ${ok ? check.detail(result) : JSON.stringify(result.body).slice(0, 160)}`);
      if (!ok) failed++;
    } catch (e) {
      console.log(`❌ ${check.name} ${mark} ${e.message}`);
      failed++;
    }
    // Pequeña pausa para no saturar el addon entre peticiones.
    await sleep(200);
  }
  console.log(`\n${checks.length - failed}/${checks.length} comprobaciones correctas`);

  if (failed) {
    console.log(`
Recordatorio: si al abrir ${base} el navegador muestra "Host Error",
no es el addon: es BeamUp diciendo que el contenedor no responde (suspendido,
desplegando o caído). Stremio tampoco podrá pedir streams hasta que /health
vuelva a responder. Comprueba desde el navegador en ${base}/diagnostico`);
  }
  process.exit(failed ? 1 : 0);
})();
