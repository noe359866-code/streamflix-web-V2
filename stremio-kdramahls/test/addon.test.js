'use strict';

// Estos tests comprueban el formato clásico con proxyHeaders de Stremio.
process.env.HYDRA_RELAY = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  manifest, parseImdbId, toStream, ADDON_ID, DEFAULT_BUDGET_MS, FULL_BUDGET_MS,
} = require('../addon');
const pipeline = require('../lib/pipeline');

const PROVIDER_NAMES = [
  'DoramasYT', 'DoramasFlix', 'Doramasia', 'TuDorama', 'DoramaExpress',
  'DeTodoPelículas', 'DoramasPrincess', 'DoramasLat', 'Latanime', 'AnimeJara',
  'InfinityAnime', 'AnimeYT', 'LACartoons', 'Danimados', 'VerPelículasUltra',
  'Cuevana 3', 'PelisJuanita', 'LaMovie', 'Embed69', 'CineHax',
  'FacilitoPlay', 'FreePelis', 'MundoDonghua', 'PelisPedia', 'AnimeD23',
  'Mundo Donghua', 'Filemoon', 'Vimeos',
];
const leaks = text => PROVIDER_NAMES.filter(
  n => String(text || '').toLowerCase().includes(n.toLowerCase()));

test('manifiesto: Hydra, solo stream, sin catálogo, IDs de IMDb', () => {
  assert.equal(manifest.id, ADDON_ID);
  assert.equal(manifest.id, 'com.streamflix.hydra');
  assert.equal(manifest.name, 'Hydra');
  assert.deepEqual(leaks(`${manifest.name} ${manifest.description}`), []);
  assert.deepEqual(manifest.resources, ['stream']);
  assert.deepEqual(manifest.types, ['movie', 'series', 'anime']);
  assert.deepEqual(manifest.idPrefixes,
    ['tt', 'kitsu', 'mal', 'anilist', 'anidb', 'tmdb', 'tvdb']);
  assert.deepEqual(manifest.catalogs, []);
  assert.equal(manifest.resources.includes('catalog'), false);
  assert.equal(manifest.resources.includes('meta'), false);
});

test('parseImdbId: película y episodio', () => {
  assert.deepEqual(parseImdbId('tt1342967'), {
    imdbId: 'tt1342967', season: null, episode: null, isEpisode: false,
  });
  assert.deepEqual(parseImdbId('tt1342967:2:5'), {
    imdbId: 'tt1342967', season: 2, episode: 5, isEpisode: true,
  });
  assert.equal(parseImdbId('kd:dyt:times'), null);
  assert.equal(parseImdbId('tt12'), null);
  assert.equal(parseImdbId(''), null);
  assert.equal(parseImdbId(null), null);
});

test('toStream: HLS con etiquetas, headers y notWebReady, sin proveedores', () => {
  const s = toStream({
    url: 'https://cdn.x.com/hls/master.m3u8?token=1',
    server: 'Filemoon',
    quality: '720p',
    headers: { Referer: 'https://filemoon.sx/e/a', Origin: 'https://filemoon.sx' },
    subtitles: [{ url: 'https://cdn.x.com/es.vtt', lang: 'spa', label: 'Español' }],
    audio: 'Sub Español',
    source: 'DoramasYT',
    matchTitle: 'Vincenzo',
    matchedSeason: 1,
    matchedEpisode: 3,
  }, 4);
  assert.equal(s.url, 'https://cdn.x.com/hls/master.m3u8?token=1');
  assert.equal(s.name, 'Hydra');
  assert.ok(s.title.includes('Hydra'));
  assert.ok(s.title.includes('720p'));
  assert.ok(s.title.includes('HLS'));
  assert.ok(s.title.includes('E3'));
  assert.ok(s.title.includes('Enlace 5'));
  assert.ok(s.description.includes('Vincenzo'));
  assert.deepEqual(leaks(`${s.title} ${s.description}`), [], 'marca neutra');
  assert.equal(s.behaviorHints.notWebReady, true);
  assert.equal(s.behaviorHints.proxyHeaders.request.Referer, 'https://filemoon.sx/e/a');
  assert.equal(s.behaviorHints.proxyHeaders.request['User-Agent'], 'Mozilla/5.0');
  assert.ok(s.behaviorHints.filename.startsWith('hydra-'));
  assert.ok(s.behaviorHints.filename.endsWith('.m3u8'));
  assert.equal(s.subtitles.length, 1);
  assert.equal(s.subtitles[0].lang, 'spa');
  assert.ok(s.subtitles[0].id.includes('hydra'));
});

test('toStream: temporada > 1 se muestra como TnEm', () => {
  const s = toStream({
    url: 'https://cdn.x.com/a.m3u8',
    server: 'Lulu',
    quality: '1080p',
    matchTitle: 'Serie',
    matchedSeason: 2,
    matchedEpisode: 7,
  });
  assert.ok(s.title.includes('T2E7'));
  assert.deepEqual(leaks(`${s.title} ${s.description}`), []);
});

// `toStream` sigue sabiendo formatear un embed porque el pipeline lo puede
// reactivar con HYDRA_EMBEDS=1; por defecto no llega ninguno.
test('toStream: MP4, iframe (solo con HYDRA_EMBEDS) y externo usan la marca Hydra', () => {
  const mp4 = toStream({
    kind: 'video', url: 'https://streamx.me/x/pelicula.mp4?x=1',
    source: 'FreePelis', server: 'FreePelis', audio: 'Latino', quality: '1080p',
    matchTitle: 'Parasite',
  });
  assert.equal(mp4.name, 'Hydra');
  assert.ok(mp4.title.includes('MP4'));
  assert.equal(mp4.behaviorHints.notWebReady, false);
  assert.equal(mp4.behaviorHints.proxyHeaders, undefined);
  assert.deepEqual(leaks(`${mp4.title} ${mp4.description}`), []);

  const embed = toStream({
    kind: 'iframe', externalUrl: 'https://facilitoplay.com/e/pelicula/496243',
    source: 'FacilitoPlay', server: 'FacilitoPlay', audio: 'Latino', quality: 'Auto',
  });
  assert.equal(embed.name, 'Hydra');
  assert.ok(embed.title.includes('Reproductor embebido'));
  assert.deepEqual(leaks(`${embed.title} ${embed.description}`), []);

  const ext = toStream({
    kind: 'external', externalUrl: 'https://freepelis.com/pelicula/x/?vod=1080p',
    source: 'FreePelis', server: 'FreePelis', audio: 'Latino', quality: 'Auto',
  });
  assert.equal(ext.name, 'Hydra');
  assert.ok(ext.title.includes('Abrir en el navegador'));
  assert.deepEqual(leaks(`${ext.title} ${ext.description}`), []);
});

test('toStream: MKV/WebM directos se anuncian con su formato y sin proxy', () => {
  const mkv = toStream({
    kind: 'video', url: 'https://cdn.example.com/peli.mkv',
    audio: 'Latino', quality: '1080p', matchTitle: 'Parasite',
  });
  assert.ok(mkv.title.includes('MKV'), mkv.title);
  assert.equal(mkv.behaviorHints.notWebReady, false);
  assert.equal(mkv.behaviorHints.proxyHeaders, undefined);
  assert.ok(mkv.behaviorHints.filename.endsWith('.mkv'));

  const webm = toStream({
    kind: 'video', url: 'https://cdn.example.com/peli.webm?token=1',
    audio: 'Sub Español', quality: '720p', matchTitle: 'Anime',
  });
  assert.ok(webm.title.includes('WEBM'), webm.title);
  assert.ok(webm.behaviorHints.filename.endsWith('.webm'));
  assert.deepEqual(leaks(`${mkv.title} ${webm.title}`), []);
});

test('toStream: un enlace directo sin `kind` tampoco se anuncia como HLS', () => {
  const s = toStream({
    url: 'https://cdn.example.com/peli.mp4', audio: 'Latino', quality: '720p', matchTitle: 'Matrix',
  });
  assert.ok(s.title.includes('MP4'), s.title);
  assert.equal(s.behaviorHints.notWebReady, false);
});

test('Hydra: el presupuesto frío cabe en el timeout de Stremio/Cloudflare', () => {
  // Stremio descarta la lista si el addon tarda demasiado y el usuario ve "no
  // hay enlaces" aunque /debug (45 s) sí los encuentre. 8 s es el techo.
  assert.ok(DEFAULT_BUDGET_MS > 0 && DEFAULT_BUDGET_MS <= 8000,
    'una primera respuesta de 16 s llega cuando Stremio ya dejó de esperar');
  assert.ok(FULL_BUDGET_MS >= 30000, 'la resolución de fondo puede tomarse su tiempo');
  assert.ok(FULL_BUDGET_MS > DEFAULT_BUDGET_MS);
  assert.ok(pipeline.SEARCH_TIMEOUT <= 8000);
  assert.ok(pipeline.INFO_TIMEOUT <= 8000);
  assert.ok(pipeline.DIRECT_TIMEOUT <= 10000);
});

test('MP4 protegido: conserva proxyHeaders si el relay está desactivado', () => {
  const result = toStream({ url: 'https://cdn.example.com/signed/token', format: 'video',
    headers: { Referer: 'https://player.example.com/', Origin: 'https://player.example.com' } });
  assert.equal(result.behaviorHints.notWebReady, true);
  assert.equal(result.behaviorHints.proxyHeaders.request.Referer, 'https://player.example.com/');
  assert.match(result.title, /MP4/);
});
