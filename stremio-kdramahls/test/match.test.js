'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  candidateTitle, titleSimilarity, bestSimilarity,
  seasonMarker, rankMatches, selectMatches, mapEpisode,
} = require('../lib/match');

test('candidateTitle: limpia ruido de las webs', () => {
  assert.equal(candidateTitle('Ver Vincenzo Capítulo 3'), 'Vincenzo');
  assert.equal(candidateTitle('Vincenzo - Sub Español'), 'Vincenzo');
  assert.equal(candidateTitle('Vincenzo (2021)'), 'Vincenzo');
  assert.equal(candidateTitle('Vincenzo Temporada 2'), 'Vincenzo');
  assert.equal(candidateTitle('Vincenzo (20 episodios)'), 'Vincenzo');
});

test('titleSimilarity: iguales, normalizados y contención', () => {
  assert.equal(titleSimilarity('Vincenzo', 'Vincenzo'), 1);
  assert.equal(titleSimilarity('Vincenzo', 'vincenzo!'), 1);
  assert.equal(titleSimilarity('Crash Landing on You', 'Crash Landing on You'), 1);
  assert.ok(titleSimilarity('Vincenzo', 'Vincenzo: City of Evil') >= 0.85);
  assert.ok(titleSimilarity('The Glory', 'Glory') >= 0.8);
  assert.equal(titleSimilarity('Vincenzo', 'La casa de papel'), 0);
  assert.equal(titleSimilarity('', 'Vincenzo'), 0);
});

test('bestSimilarity: se queda con el mejor alias', () => {
  const names = ['Crash Landing on You', 'Amor de aterrizaje de emergencia'];
  assert.equal(bestSimilarity(names, 'Amor de aterrizaje de emergencia'), 1);
  assert.ok(bestSimilarity(names, 'Crash Landing on You') >= 0.99);
});

test('seasonMarker: detecta la temporada en el título de la web', () => {
  assert.equal(seasonMarker('Squid Game season 3'), 3);
  assert.equal(seasonMarker('El Juego del Calamar 3 Latino'), 3);
  assert.equal(seasonMarker('El juego del calamar 2 Latino'), 2);
  assert.equal(seasonMarker('Hospital Playlist 2'), 2);
  assert.equal(seasonMarker('Temporada 4'), 4);
  assert.equal(seasonMarker('Vincenzo'), null);
  assert.equal(seasonMarker('Squid Game (El juego del calamar)'), null);
  assert.equal(seasonMarker('Class of 2020'), null);
  assert.equal(seasonMarker(''), null);
});

test('rankMatches: prefiere la ficha de la temporada pedida', () => {
  const list = [
    { title: 'Squid Game season 3', year: 2025, ref: 's3' },
    { title: 'El Juego del Calamar 3 Latino', year: 2025, ref: 's3b' },
    { title: 'El juego del calamar 2 Latino', year: 2024, ref: 's2' },
    { title: 'Squid Game (El juego del calamar)', year: 2021, ref: 's1' },
  ];
  const names = ['Squid Game', 'El juego del calamar'];
  assert.equal(rankMatches(names, list, { year: 2021, season: 1 })[0].ref, 's1');
  assert.equal(rankMatches(names, list, { season: 2 })[0].ref, 's2');
  assert.ok(['s3', 's3b'].includes(rankMatches(names, list, { season: 3 })[0].ref));
});

test('rankMatches: usa la temporada declarada por la web (AsiaLiveAction)', () => {
  const list = [
    { title: 'Vincenzo', season: 1, ref: 's1' },
    { title: 'Vincenzo', season: 2, ref: 's2' },
  ];
  assert.equal(rankMatches(['Vincenzo'], list, { season: 2 })[0].ref, 's2');
  assert.equal(rankMatches(['Vincenzo'], list, { season: 1 })[0].ref, 's1');
});

test('rankMatches: ordena por similitud, año y posición', () => {
  const ranked = rankMatches(
    ['Vincenzo'],
    [
      { title: 'Vincenzo', year: 2021, ref: 'a' },
      { title: 'Vincenzo (serie)', year: 2021, ref: 'b' },
      { title: 'La casa de papel', year: 2017, ref: 'c' },
    ],
    { year: 2021 }
  );
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].ref, 'a');
  assert.equal(ranked[0].matchScore, 1);
  assert.equal(ranked[0].yearMatch, true);
  assert.equal(ranked[2].ref, 'c');
  assert.equal(ranked[2].matchScore, 0);
});

test('rankMatches: año distinto penaliza', () => {
  const ranked = rankMatches(['Vincenzo'], [{ title: 'Vincenzo: City of Evil', year: 1999 }], { year: 2021 });
  assert.equal(ranked[0].yearMatch, false);
  assert.ok(ranked[0].score < 0.95);
});

test('selectMatches: fuerte, medio por año y único resultado', () => {
  const strong = selectMatches(rankMatches(['Vincenzo'], [
    { title: 'Vincenzo', ref: 'a' },
    { title: 'Vincenzo', ref: 'b' },
    { title: 'Vincenzo', ref: 'c' },
  ]));
  assert.equal(strong.length, 2);
  assert.equal(strong[0].ref, 'a');

  const medium = selectMatches(rankMatches(
    ['Amor de aterrizaje de emergencia'],
    [{ title: 'Amor de aterrizaje', year: 2019, ref: 'm' }],
    { year: 2019 }
  ));
  assert.equal(medium.length, 1);
  assert.equal(medium[0].ref, 'm');

  const single = selectMatches(rankMatches(
    ['Amor de aterrizaje de emergencia'],
    [{ title: 'Aterrizaje de emergencia', ref: 's' }]
  ));
  assert.equal(single.length, 1);

  const none = selectMatches(rankMatches(
    ['Vincenzo'],
    [{ title: 'La casa de papel' }, { title: 'Sense8' }]
  ));
  assert.deepEqual(none, []);
});

test('selectMatches: no cae en fichas de otra temporada si hay opción', () => {
  const ranked = rankMatches(
    ['Squid Game'],
    [
      { title: 'Squid Game season 3', ref: 's3' },
      { title: 'Squid Game 2 Latino', ref: 's2' },
      { title: 'Squid Game', ref: 's1' },
    ],
    { season: 1 }
  );
  const picked = selectMatches(ranked, { max: 2 });
  assert.deepEqual(picked.map((p) => p.ref), ['s1']);
  assert.ok(!picked.some((p) => p.seasonMismatch));
});

test('rankMatches: un número del título no es temporada sin más pistas', () => {
  const ranked = rankMatches(['Room No. 9'], [{ title: 'Room No. 9', ref: 'r' }], { season: 1 });
  assert.equal(ranked[0].seasonMismatch, false);
  assert.equal(selectMatches(ranked)[0].ref, 'r');
});

test('selectMatches: descarta otras temporadas cuando el sitio las separa', () => {
  const ranked = rankMatches(
    ['Squid Game'],
    [{ title: 'Squid Game 2', ref: 's2' }, { title: 'Squid Game 3', ref: 's3' }],
    { season: 1 }
  );
  assert.deepEqual(selectMatches(ranked), []);
});

test('mapEpisode: coincidencia exacta', () => {
  const meta = { videos: [
    { season: 1, episode: 1 }, { season: 1, episode: 2 },
    { season: 2, episode: 1 },
  ] };
  assert.deepEqual(mapEpisode(meta, { season: 2, episode: 1 }), { season: 2, episode: 1, exact: true });
});

test('mapEpisode: una sola temporada con nº absoluto', () => {
  const meta = { videos: Array.from({ length: 16 }, (_, i) => ({ season: 1, episode: i + 1 })) };
  const ep = mapEpisode(meta, { season: 2, episode: 3 }, { absolute: 11 });
  assert.deepEqual(ep, { season: 1, episode: 11, exact: false, absolute: true });
});

test('mapEpisode: temporada inexistente usa absoluto en otra temporada', () => {
  const meta = { videos: [
    { season: 1, episode: 1 }, { season: 1, episode: 2 },
    { season: 2, episode: 1 }, { season: 2, episode: 2 },
  ] };
  const ep = mapEpisode(meta, { season: 3, episode: 1 }, { absolute: 5 });
  assert.equal(ep, null);
  const ep2 = mapEpisode(meta, { season: 3, episode: 1 }, { absolute: 2 });
  assert.deepEqual(ep2, { season: 1, episode: 2, exact: false, absolute: true });
});

test('mapEpisode: película usa el primer vídeo / episodio 0', () => {
  assert.deepEqual(
    mapEpisode({ videos: [{ season: 1, episode: 0 }] }, { movie: true }),
    { season: 1, episode: 0, exact: true }
  );
  assert.deepEqual(
    mapEpisode({ videos: [{ season: 1, episode: 1 }] }, { movie: true }),
    { season: 1, episode: 1, exact: true }
  );
  assert.deepEqual(
    mapEpisode({ videos: [] }, { season: 1, episode: 4 }),
    { season: 1, episode: 4, exact: false }
  );
});
