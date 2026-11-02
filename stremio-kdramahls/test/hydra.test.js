'use strict';

/**
 * Hydra: marca neutra + todas las fuentes activas.
 *
 * Comprueba las cuatro superficies públicas del addon: manifiesto, landing,
 * /health y /debug (además de los títulos de los streams, en addon.test.js).
 * El nombre de un proveedor puede seguir apareciendo en el código, los logs y
 * la documentación técnica, pero NUNCA en lo que ve el usuario.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { manifest } = require('../addon');
const { landingPage, publicDebug, server } = require('../server');
const proxyConfig = require('../proxy.config.json');
const {
  ALL_SOURCES, DEFAULT_SOURCES, MAX_STREAMS, effectiveSources, embedsEnabled,
  scraperEnabled,
} = require('../lib/pipeline');

const PROVIDER_NAMES = [
  'DoramasYT', 'DoramasFlix', 'Doramasia', 'TuDorama', 'DoramaExpress',
  'DeTodoPelículas', 'DoramasPrincess', 'DoramasLat', 'Latanime', 'AnimeJara',
  'InfinityAnime', 'AnimeYT', 'LACartoons', 'Danimados', 'VerPelículasUltra',
  'Cuevana 3', 'PelisJuanita', 'LaMovie', 'Embed69', 'CineHax',
  'FacilitoPlay', 'FreePelis', 'MundoDonghua', 'PelisPedia', 'AnimeD23',
  'Mundo Donghua', 'PelisPedia', 'AnimeD23',
  'Vimeus', 'TukiPlay', 'VideoAPI', 'TONPlayer',
];
const leaks = text => PROVIDER_NAMES.filter(
  n => String(text || '').toLowerCase().includes(n.toLowerCase()));

test('Hydra: las 31 fuentes están activas por defecto (v3.10.0)', () => {
  assert.equal(ALL_SOURCES.length, 31, '27 históricas + 4 players de embed');
  assert.equal(DEFAULT_SOURCES.length, ALL_SOURCES.length,
    'ninguna fuente queda fuera por experimental o desactivada');
  assert.equal(new Set(DEFAULT_SOURCES.map(s => s.key)).size, ALL_SOURCES.length,
    'no hay fuentes duplicadas');
  assert.ok(MAX_STREAMS >= ALL_SOURCES.length,
    'hay hueco para un enlace de cada fuente');
  assert.equal(scraperEnabled(), true, 'el scraper HLS está activo por defecto');
  assert.equal(embedsEnabled(), false, 'los iframes siguen apagados');
  assert.equal(effectiveSources().length, 31, 'todas participan');
  for (const key of ['e69', 'chx', 'fpy', 'fpl', 'mdh', 'ppd', 'ad23',
    'tuk', 'vap', 'vim', 'ton']) {
    assert.ok(DEFAULT_SOURCES.some(s => s.key === key), `falta ${key}`);
  }
});

test('Hydra: el manifiesto no nombra proveedores', () => {
  assert.equal(manifest.name, 'Hydra');
  assert.equal(manifest.id, 'com.streamflix.hydra');
  assert.deepEqual(leaks(JSON.stringify(manifest)), []);
  assert.ok(manifest.logo.includes('logo.png'));
});

test('Hydra: el manifiesto acepta anime y catálogos con IDs externos', () => {
  assert.ok(manifest.types.includes('anime'), 'sin anime Stremio no llama al addon');
  for (const prefix of ['tt', 'kitsu', 'mal', 'anilist', 'anidb', 'tmdb', 'tvdb']) {
    assert.ok(manifest.idPrefixes.includes(prefix), `falta el prefijo ${prefix}`);
  }
});

test('Hydra: la landing no nombra proveedores', () => {
  const html = landingPage({
    headers: { host: '7e2a912be9c9-kdrama-hls.baby-beamup.club' },
  });
  assert.ok(html.includes('Hydra'));
  assert.ok(html.includes('/manifest.json'));
  assert.deepEqual(leaks(html), []);
});

test('Hydra: /debug oculta las fuentes salvo con reveal', () => {
  const fake = {
    ok: true,
    reason: 'CineHax: 403',
    sources: [{ source: 'CineHax', label: 'CineHax', count: 2, diag: [] }],
    streams: [{ source: 'FreePelis', server: 'FreePelis', url: 'https://streamx.me/x.mp4' }],
  };
  const hidden = publicDebug(fake, false);
  assert.deepEqual(leaks(JSON.stringify(hidden)), []);
  assert.equal(hidden.sources[0].source, undefined);
  assert.equal(hidden.sources[0].label, undefined);
  assert.equal(hidden.sources[0].count, 2);
  assert.equal(hidden.streams[0].url, 'https://streamx.me/x.mp4');
  assert.equal(hidden.streams[0].source, undefined);

  const shown = publicDebug(fake, true);
  assert.equal(shown.sources[0].source, 'CineHax');
  assert.equal(shown.streams[0].server, 'FreePelis');
});

test('Hydra: /health y /manifest.json públicos sin nombres de proveedores', async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.name, 'Hydra');
    assert.equal(health.sources, ALL_SOURCES.length);
    assert.equal(health.availableSources, ALL_SOURCES.length);
    assert.equal(health.activeSources, effectiveSources().length,
      'v3.10.0: las 31 fuentes activas, sin iframes');
    assert.equal(health.activeSources, 31);
    assert.equal(health.scrapeEmbeds, true);
    assert.equal(health.embedsEnabled, false);
    // v3.10.1: el proxy del repo está activo por defecto, pero /health y
    // manifiesto/landing NUNCA deben exponer usuario ni contraseña en claro.
    assert.equal(health.proxy.enabled, true);
    assert.equal(health.proxy.source, 'repo');
    assert.match(health.proxy.target, /\*\*\*:\*\*\*/);
    assert.equal(health.relay.enabled, true, 'relay de HLS activo por defecto');
    assert.equal(health.relay.video, false);
    const rawHealth = JSON.stringify(health);
    assert.ok(!rawHealth.includes(proxyConfig.username));
    assert.ok(!rawHealth.includes(proxyConfig.password));
    assert.deepEqual(leaks(rawHealth), []);

    const badRelay = await fetch(`http://127.0.0.1:${port}/relay.m3u8?t=bad`);
    assert.equal(badRelay.status, 400, 'no es un proxy abierto');

    const diag = await fetch(`http://127.0.0.1:${port}/diagnostico`);
    assert.equal(diag.status, 200);
    assert.match(diag.headers.get('content-type') || '', /text\/html/);
    const diagHtml = await diag.text();
    assert.match(diagHtml, /Host Error/, 'la página explica el error de BeamUp');
    assert.match(diagHtml, /\/health/);
    assert.deepEqual(leaks(diagHtml), [], 'tampoco en la página de diagnóstico');

    const publicManifest = await (await fetch(`http://127.0.0.1:${port}/manifest.json`)).json();
    assert.equal(publicManifest.name, 'Hydra');
    assert.equal(publicManifest.id, 'com.streamflix.hydra');
    assert.equal(publicManifest.logo, `http://127.0.0.1:${port}/logo.png`,
      'el logo se sirve desde el propio addon, no desde un repo privado');
    assert.deepEqual(leaks(JSON.stringify(publicManifest)), []);

    // /resolve traduce un ID de anime a IMDb (sin red: se inyecta en el test
    // de stremioIds; aquí solo se comprueba que la ruta existe y responde).
    const resolve = await (await fetch(`http://127.0.0.1:${port}/resolve?id=tt6751668&type=movie`)).json();
    assert.equal(resolve.ok, true);
    assert.equal(resolve.normalized.id, 'tt6751668');

    const logo = await fetch(`http://127.0.0.1:${port}/logo.png`);
    const bytes = new Uint8Array(await logo.arrayBuffer());
    assert.equal(logo.status, 200);
    assert.match(logo.headers.get('content-type') || '', /image\/png/);
    assert.ok(bytes.length > 1000);
    assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'firma PNG');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
