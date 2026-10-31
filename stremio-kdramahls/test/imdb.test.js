'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseImdbId, parseCinemeta, parseSuggestion, parseImdbHtml,
  parseTmdbTitles, parseTmdbAltTitles, parseImdbAkas, parseTmdbSearchId,
  queriesFromInfo, absoluteEpisode, cleanName, yearOf,
} = require('../lib/imdb');

test('parseImdbId: formatos de Stremio', () => {
  assert.deepEqual(parseImdbId('tt0111161'), {
    imdbId: 'tt0111161', season: null, episode: null, isEpisode: false,
  });
  assert.deepEqual(parseImdbId('tt1342967:1:3'), {
    imdbId: 'tt1342967', season: 1, episode: 3, isEpisode: true,
  });
  assert.equal(parseImdbId('tt1342967:1'), null);
  assert.equal(parseImdbId('nm1234567'), null);
  assert.equal(parseImdbId('tt1342967:1:3:4'), null);
});

test('parseCinemeta: nombre, año, TMDB id, episodios', () => {
  const meta = parseCinemeta({
    meta: {
      id: 'tt1342967',
      type: 'series',
      name: 'Vincenzo',
      releaseInfo: '2021–2021',
      moviedb_id: 99999,
      genres: ['Drama', 'Crime'],
      videos: [
        { season: 1, episode: 1, name: 'Episodio 1' },
        { season: 1, number: 2, name: 'Episodio 2' },
        { season: 2, number: 1 },
      ],
    },
  });
  assert.equal(meta.name, 'Vincenzo');
  assert.equal(meta.year, 2021);
  assert.equal(meta.tmdbId, '99999');
  assert.equal(meta.type, 'series');
  assert.equal(meta.videos.length, 3);
  assert.deepEqual(meta.videos[1], {
    season: 1, episode: 2, name: 'Episodio 2', released: '',
  });
  assert.deepEqual(meta.genres, ['Drama', 'Crime']);
});

test('parseCinemeta: sin meta devuelve null', () => {
  assert.equal(parseCinemeta(null), null);
  assert.equal(parseCinemeta({ meta: null }), null);
  assert.equal(parseCinemeta({ meta: {} }), null);
});

test('parseSuggestion: elige el id exacto y detecta serie', () => {
  const sug = parseSuggestion({
    d: [
      { id: 'tt0000001', l: 'Otra cosa', y: 2000, q: 'feature' },
      { id: 'tt1342967', l: 'Vincenzo', y: 2021, q: 'TV series' },
    ],
  }, 'tt1342967');
  assert.equal(sug.name, 'Vincenzo');
  assert.equal(sug.year, 2021);
  assert.equal(sug.type, 'series');
  assert.equal(parseSuggestion({ d: [] }), null);
});

test('parseSuggestion: rechaza resultados de otro id', () => {
  // Pasa de verdad: consultar por tt-id puede devolver coincidencias de otro título.
  assert.equal(parseSuggestion({ d: [{ id: 'tt0000001', l: 'Otra cosa', q: 'short' }] }, 'tt13433812'), null);
  assert.equal(parseSuggestion({ d: [{ id: 'tt13433812', l: 'Vincenzo', q: 'TV series' }] }, 'tt13433812').name, 'Vincenzo');
});

test('parseImdbHtml: og:title, año y alternateName', () => {
  const html = `
    <html><head>
      <title>Vincenzo (TV Series 2021–2021) - IMDb</title>
      <meta property="og:title" content="Vincenzo (TV Series 2021–2021)">
      <script type="application/ld+json">
        {"@type":"TVSeries","name":"Vincenzo","alternateName":["Vincenzo (serie de TV)","Binsenjo"]}
      </script>
    </head></html>`;
  const out = parseImdbHtml(html);
  assert.equal(out.name, 'Vincenzo');
  assert.equal(out.year, 2021);
  assert.ok(out.aliases.includes('Binsenjo'));
  // "(serie de TV)" se limpia como sufijo de tipo
  assert.ok(out.aliases.includes('Vincenzo'));
  assert.ok(!out.aliases.includes('Vincenzo (serie de TV)'));
});

test('parseTmdbTitles: título localizado desde og:title y JSON-LD', () => {
  const html = `
    <html><head>
      <title>Amor de aterrizaje de emergencia — The Movie Database (TMDB)</title>
      <meta property="og:title" content="Amor de aterrizaje de emergencia">
      <script type="application/ld+json">
        {"@type":"TVSeries","name":"Amor de aterrizaje de emergencia","alternateName":"Crash Landing on You"}
      </script>
    </head></html>`;
  const titles = parseTmdbTitles(html);
  assert.ok(titles.includes('Amor de aterrizaje de emergencia'));
  assert.ok(titles.includes('Crash Landing on You'));
  assert.ok(!titles.some((t) => /The Movie Database/.test(t)));
});

test('parseTmdbAltTitles: filas título/país de /titles', () => {
  const html = `<table>
    <tr><th>Título</th><th>País</th></tr>
    <tr><td>Amor de aterrizaje de emergencia</td><td><a href="#">ES</a></td></tr>
    <tr><td>Crash Landing on You</td><td><a href="#">US</a></td></tr>
  </table>`;
  const rows = parseTmdbAltTitles(html);
  assert.deepEqual(rows[0], { title: 'Amor de aterrizaje de emergencia', country: 'ES' });
  assert.ok(rows.some((r) => r.title === 'Crash Landing on You' && r.country === 'US'));
  assert.ok(!rows.some((r) => /^título$/i.test(r.title)));
  assert.deepEqual(parseTmdbAltTitles(''), []);
});

test('parseTmdbAltTitles: no pierde filas con la columna tipo vacía', () => {
  const html = '<table><tr><td>Squid Game</td><td></td></tr><tr><td>Ojingeo Geim</td><td>Revised romanization</td></tr></table>';
  const rows = parseTmdbAltTitles(html);
  assert.ok(rows.some((r) => r.title === 'Squid Game'));
  assert.ok(rows.some((r) => r.title === 'Ojingeo Geim'));
});

test('parseImdbAkas: filas "also known as" con país', () => {
  const html = `<table>
    <tr><td class="aka-item__name">Amor de aterrizaje de emergencia</td><td class="aka-item__details">(Spain)</td></tr>
    <tr><td class="aka-item__name">Crash Landing on You</td><td class="aka-item__details">(United States)</td></tr>
  </table>`;
  const akas = parseImdbAkas(html);
  assert.deepEqual(akas[0], { title: 'Amor de aterrizaje de emergencia', place: 'Spain' });
  assert.ok(akas.some((a) => a.title === 'Crash Landing on You'));
  assert.deepEqual(parseImdbAkas(''), []);
});

test('parseImdbAkas: estructura nueva en lista (<li>)', () => {
  const html = `<ul>
    <li class="ipc-metadata-list__item">
      <span class="ipc-metadata-list-item__label">Argentina</span>
      <ul><li class="ipc-inline-list__item">Aterrizaje de emergencia en tu corazón</li></ul>
    </li>
  </ul>`;
  const akas = parseImdbAkas(html);
  assert.ok(akas.some((a) => a.title === 'Aterrizaje de emergencia en tu corazón'));
});

test('parseTmdbSearchId: enlaces con y sin slug', () => {
  assert.equal(parseTmdbSearchId('<a href="https://www.themoviedb.org/tv/94796?language=es-MX">x</a>', 'tv'), '94796');
  assert.equal(parseTmdbSearchId('<a href="/tv/94796-crash-landing-on-you">x</a>', 'tv'), '94796');
  assert.equal(parseTmdbSearchId('<a href="/movie/1460615">x</a>', 'movie'), '1460615');
  assert.equal(parseTmdbSearchId('<a href="/tv/x">x</a>', 'tv'), '');
});

test('cleanName: quita sufijos de idioma, año y tipo', () => {
  assert.equal(cleanName('Vincenzo - Sub Español'), 'Vincenzo');
  assert.equal(cleanName('Vincenzo (2021)'), 'Vincenzo');
  assert.equal(cleanName('Vincenzo (TV Series 2021–2021)'), 'Vincenzo');
  assert.equal(cleanName('  Amor   de aterrizaje  '), 'Amor de aterrizaje');
  assert.equal(yearOf('2021–2022'), 2021);
  assert.equal(yearOf('sin año'), null);
});

test('queriesFromInfo: alias en español primero, sin duplicados', () => {
  const info = {
    name: 'Crash Landing on You',
    aliases: ['Amor de aterrizaje de emergencia'],
    names: ['Crash Landing on You', 'Amor de aterrizaje de emergencia', '爱的迫降'],
  };
  const q = queriesFromInfo(info);
  assert.equal(q[0], 'Amor de aterrizaje de emergencia');
  assert.ok(q.includes('Crash Landing on You'));
  assert.equal(new Set(q.map((x) => x.toLowerCase())).size, q.length);
  assert.deepEqual(queriesFromInfo(null), []);
});

test('queriesFromInfo: variantes antes de ":" y sin paréntesis', () => {
  const q = queriesFromInfo({
    name: 'Vincenzo: City of Evil',
    aliases: [],
    names: ['Vincenzo: City of Evil'],
  });
  assert.ok(q.includes('Vincenzo'));
});

test('absoluteEpisode: los especiales (temporada 0) no cuentan', () => {
  const info = { videos: [
    { season: 0, episode: 1 }, { season: 0, episode: 2 },
    { season: 1, episode: 1 }, { season: 1, episode: 2 }, { season: 1, episode: 3 },
    { season: 2, episode: 1 },
  ] };
  assert.equal(absoluteEpisode(info, 1, 3), 3);
  assert.equal(absoluteEpisode(info, 2, 1), 4);
  assert.equal(absoluteEpisode(info, 0, 2), 2);
});

test('absoluteEpisode: cuenta episodios de temporadas previas', () => {
  const info = {
    videos: [
      { season: 1, episode: 1 }, { season: 1, episode: 2 }, { season: 1, episode: 3 },
      { season: 2, episode: 1 }, { season: 2, episode: 2 },
    ],
  };
  assert.equal(absoluteEpisode(info, 1, 2), 2);
  assert.equal(absoluteEpisode(info, 2, 1), 4);
  assert.equal(absoluteEpisode(info, 2, 2), 5);
  assert.equal(absoluteEpisode({ videos: [] }, 2, 3), 3);
  assert.equal(absoluteEpisode(info, null, 3), 3);
});
