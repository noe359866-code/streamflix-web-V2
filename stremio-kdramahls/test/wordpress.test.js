'use strict';

const test = require('node:test');
const assert = require('node:assert');

const wp = require('../lib/wordpress');

const TDR = wp.SITES.find((s) => s.key === 'tdr');
const DFB = wp.SITES.find((s) => s.key === 'dfb');

// ---------------------------------------------------------------------------
// Configuración
// ---------------------------------------------------------------------------

test('SITES: incluye TuDorama, DoramaExpress y DoramasFlix.beer', () => {
  assert.deepEqual(wp.SITES.map((s) => s.key), ['tdr', 'dex', 'dfb']);
  assert.equal(TDR.base, 'https://tudorama.com');
  assert.equal(DFB.base, 'https://doramasflix.beer');
});

test('fillTemplate: sustituye las variables de la ruta', () => {
  assert.equal(
    wp.fillTemplate('/ver/{slug}-s{S}x{E}/', { slug: 'hola', S: 2, E: 7 }),
    '/ver/hola-s2x7/'
  );
});

test('episodeSlug: .beer quita el año de la ficha', () => {
  assert.equal(wp.episodeSlug(DFB, 'tigers-sniff-the-rose-2026'), 'tigers-sniff-the-rose');
  assert.equal(wp.episodeSlug(DFB, 'tigers-sniff-the-rose'), 'tigers-sniff-the-rose');
  // En TuDorama el slug se respeta tal cual
  assert.equal(wp.episodeSlug(TDR, 'vincenzo'), 'vincenzo');
});

// ---------------------------------------------------------------------------
// Buscador
// ---------------------------------------------------------------------------

test('parseSearchResults: TuDorama (/serie/<slug>/)', () => {
  const html = `
    <div class="resultado">
      <a href="https://tudorama.com/serie/vincenzo/"><img src="x.jpg"></a>
      <h3><a href="https://tudorama.com/serie/vincenzo/">Vincenzo</a></h3>
    </div>
    <div class="resultado">
      <h3><a href="https://tudorama.com/serie/vincenzo-latino/">Vincenzo Latino</a></h3>
    </div>`;
  const out = wp.parseSearchResults(html, TDR);
  assert.deepEqual(out.map((x) => x.slug), ['vincenzo', 'vincenzo-latino']);
  assert.equal(out[0].title, 'Vincenzo');
});

test('parseSearchResults: DoramasFlix.beer (/series/<slug>-<año>/)', () => {
  const html = `
    <a href="https://doramasflix.beer/series/tigers-sniff-the-rose-2026/">Tigers Sniff the Rose (2026)</a>
    <a href="https://doramasflix.beer/series/summer-vacation-2026/">Summer Vacation (2026)</a>
    <a href="https://doramasflix.beer/peliculas/hope/">Hope</a>`;
  const out = wp.parseSearchResults(html, DFB);
  assert.deepEqual(out.map((x) => x.slug), ['tigers-sniff-the-rose-2026', 'summer-vacation-2026']);
});

test('parseSearchResults: sin resultados', () => {
  assert.deepEqual(wp.parseSearchResults('<p>No results</p>', DFB), []);
});

// ---------------------------------------------------------------------------
// Ficha
// ---------------------------------------------------------------------------

test('parseDetail: temporada y episodios (TuDorama)', () => {
  const html = `
    <html><head>
      <meta property="og:title" content="Vincenzo » TuDorama">
      <meta property="og:image" content="https://media.themoviedb.org/t/p/w342/x.jpg">
    </head><body>
      <h1>Vincenzo</h1>
      <p><strong>Año:</strong> 2021</p>
      <a href="https://tudorama.com/ver/vincenzo-s1x1/">Episodio 1</a>
      <a href="https://tudorama.com/ver/vincenzo-s1x2/">Episodio 2</a>
      <a href="https://tudorama.com/ver/otro-drama-s1x1/">Otro</a>
    </body></html>`;
  const d = wp.parseDetail(html, TDR);
  assert.equal(d.title, 'Vincenzo');
  assert.equal(d.year, 2021);
  assert.equal(d.poster, 'https://media.themoviedb.org/t/p/w342/x.jpg');
  assert.deepEqual(d.episodes.map((e) => `${e.season}x${e.episode}`), ['1x1', '1x2', '1x1']);
});

test('parseDetail: episodios con dos dígitos (DoramasFlix.beer)', () => {
  const html = `
    <h1>Tigers Sniff the Rose (2026)</h1>
    <a href="https://doramasflix.beer/episodios/tigers-sniff-the-rose-1x01/">1x1</a>
    <a href="https://doramasflix.beer/episodios/tigers-sniff-the-rose-1x17/">1x17</a>`;
  const d = wp.parseDetail(html, DFB);
  assert.equal(d.year, 2026);
  assert.deepEqual(d.episodes.map((e) => `${e.season}x${e.episode}`), ['1x1', '1x17']);
});

// ---------------------------------------------------------------------------
// Embeds de la página de episodio
// ---------------------------------------------------------------------------

test('extractEmbeds: iframes, data-*, JSON y hosts conocidos', () => {
  const html = `
    <iframe src="https://filemoon.sx/e/abc123" allowfullscreen></iframe>
    <div data-player="https://voe.sx/e/xyz"></div>
    <script>var allVideos = {"server":"https:\\/\\/ok.ru\\/videoembed\\/123"};
      fetch("https://embedshortener.co/e/eyJhbGciOi.eyJsaW5rIjoiIn0.firma")</script>
    <a href="https://1cloudfile.com/2MRl5">Cloud</a>
    <a href="https://cdn.tudorama.com/esp/download-2.php?id=r24d7x288cxo">Descargar</a>`;
  const out = wp.extractEmbeds(html, 'https://tudorama.com/ver/vincenzo-s1x3/');
  const urls = out.map((e) => e.url);
  assert.ok(urls.includes('https://filemoon.sx/e/abc123'));
  assert.ok(urls.includes('https://voe.sx/e/xyz'));
  assert.ok(urls.includes('https://ok.ru/videoembed/123'));
  assert.ok(urls.some((u) => u.startsWith('https://embedshortener.co/e/')));
  assert.ok(urls.some((u) => u.includes('download-2.php?id=r24d7x288cxo')));
  // No se cuelan enlaces de 1cloudfile (no es reproductor HLS conocido)
  assert.ok(!urls.some((u) => u.includes('1cloudfile')));
});

test('extractEmbeds: sin duplicados y sin enlaces de la propia web', () => {
  const html = `
    <iframe src="https://voe.sx/e/aaa"></iframe>
    <iframe src="https://voe.sx/e/aaa"></iframe>
    <a href="https://tudorama.com/ver/vincenzo-s1x2/">Anterior</a>
    <a href="https://www.facebook.com/share">FB</a>`;
  const out = wp.extractEmbeds(html, 'https://tudorama.com/ver/vincenzo-s1x3/');
  assert.equal(out.filter((e) => e.url.includes('voe.sx')).length, 1);
  assert.ok(!out.some((e) => /facebook/.test(e.url)));
});

test('extractEmbeds: página sin embeds', () => {
  assert.deepEqual(wp.extractEmbeds('<html><body><p>hola</p></body></html>'), []);
});

// ---------------------------------------------------------------------------
// Fuente
// ---------------------------------------------------------------------------

test('createSource: expone el interfaz que espera el pipeline', () => {
  const src = wp.createSource(TDR);
  assert.equal(src.key, 'wp-tdr');
  assert.equal(src.label, 'TuDorama');
  for (const fn of ['searchShows', 'getMeta', 'getStreams']) {
    assert.equal(typeof src[fn], 'function', fn);
  }
});

test('parseDetail: completa los episodios que la ficha solo enlaza a medias', () => {
  const html = `
    <h1>Vincenzo</h1>
    <p><strong>Año:</strong> 2021</p>
    <p>21 Episodios</p>
    <a href="https://doramasflix.beer/episodios/vincenzo-1x01/">1x1</a>
    <a href="https://doramasflix.beer/episodios/vincenzo-1x08/">1x8</a>`;
  const d = wp.parseDetail(html, { ...DFB, episodeRe: /\/episodios\/([a-z0-9][a-z0-9-]*?)-(\d{1,2})x(\d{1,3})\/?/gi });
  assert.equal(d.episodes.length, 21);
  assert.equal(d.episodes[d.episodes.length - 1].episode, 21);
});

test('parseSearchResults: usa el <h3> como título si lo hay', () => {
  const html = `
    <article>
      <a href="https://tudorama.com/serie/vincenzo/"><img src="v.jpg"></a>
      <h3><a href="https://tudorama.com/serie/vincenzo/">Vincenzo</a></h3>
    </article>`;
  const out = wp.parseSearchResults(html, TDR);
  assert.equal(out[0].title, 'Vincenzo');
});

test('extractEmbeds: rutas relativas de API (builds nuevas de Next.js)', () => {
  const html = '<script>{"servers":[{"link":"/api/embed/vincenzo-1x3?s=1"}]}</script>';
  const out = wp.extractEmbeds(html, 'https://doramasia.com/capitulos/vincenzo-1x3');
  assert.deepEqual(out.map((e) => e.url), ['https://doramasia.com/api/embed/vincenzo-1x3?s=1']);
});

const DEX = wp.SITES.find((s) => s.key === 'dex');

test('SITES: incluye DoramaExpress con /serie y /episodio', () => {
  assert.ok(DEX, 'falta el sitio dex');
  assert.equal(DEX.base, 'https://doramaexpress.com');
  assert.equal(DEX.detailPath, '/serie/{slug}/');
  assert.deepEqual(DEX.episodePaths, ['/episodio/{slug}-{S}x{E}/', '/episodio/{slug}-{S}x{E}']);
});

test('parseSearchResults: DoramaExpress (/serie/<slug>/)', () => {
  const html = `
    <h2 class="title"><a href="https://doramaexpress.com/serie/vincenzo/" title="Vincenzo">Vincenzo</a></h2>
    <h2 class="title"><a href="https://doramaexpress.com/serie/agente-kim-reactivado/">Agente Kim reactivado</a></h2>`;
  const out = wp.parseSearchResults(html, DEX);
  assert.deepEqual(out.map((x) => x.slug), ['vincenzo', 'agente-kim-reactivado']);
  assert.equal(out[0].title, 'Vincenzo');
});

test('parseDetail: DoramaExpress (Episodios 20 + enlaces /episodio/)', () => {
  const html = `
    <h1>Vincenzo</h1>
    <div>Episodios <span>20</span></div>
    <a href="https://doramaexpress.com/episodio/vincenzo-1x1/">1x01</a>
    <a href="https://doramaexpress.com/episodio/vincenzo-1x2/">1x02</a>`;
  const d = wp.parseDetail(html, DEX);
  assert.equal(d.title, 'Vincenzo');
  assert.equal(d.declaredTotal, 20);
  assert.equal(d.episodes.length, 20);
  assert.deepEqual(d.episodes.slice(0, 2).map((e) => e.episode), [1, 2]);
  assert.ok(d.episodes[0].url.endsWith('/episodio/vincenzo-1x1/'));
});

test('parseDetail: ficha sin listado pero con S1 EP20 (fallback)', () => {
  const d = wp.parseDetail('<h1>Otra serie</h1><span>HD 1080P</span><span>S1 EP20</span>', DEX);
  assert.equal(d.declaredTotal, 20);
  assert.equal(d.episodes.length, 20);
});

test('fillTemplate: URL de episodio de DoramaExpress', () => {
  assert.equal(
    wp.fillTemplate(DEX.episodePaths[0], { slug: 'vincenzo', S: 1, E: 3 }),
    '/episodio/vincenzo-1x3/'
  );
});

test('parseDetail: ignora el "N Episodios" de las relacionadas al final', () => {
  const filler = '<div>' + 'relleno '.repeat(4000) + '</div>';
  const html = `
    <h1>Vincenzo</h1>
    <span>Episodios 20</span>
    ${filler}
    <h3>Relacionadas</h3><p>Otra serie — 16 Episodios</p>`;
  const d = wp.parseDetail(html, DEX);
  assert.equal(d.declaredTotal, 20);
  assert.equal(d.episodes.length, 20);
});

test('parseSearchResults: DoramaExpress corta antes de "Series Destacadas"', () => {
  const html = `
    <h1>Search results for "vincenzo"</h1>
    <div class="search-results">
      <div class="item">
        <a href="https://doramaexpress.com/serie/vincenzo/" title="Vincenzo">
          <img alt="Vincenzo" src="https://image.tmdb.org/t/p/w500/x.jpg">
        </a>
        <h3>Vincenzo</h3>
      </div>
    </div>
    <h2>Series Destacadas</h2>
    <a href="https://doramaexpress.com/serie/love-in-disguise/">1 Amor Disfrazado 2026 | 3.178 vistas</a>
    <a href="https://doramaexpress.com/serie/doctor-x-mafia-in-white/">2 Doctora X 2.455 vistas</a>`;
  const out = wp.parseSearchResults(html, DEX);
  assert.deepEqual(out.map((x) => x.slug), ['vincenzo']);
  assert.equal(out[0].title, 'Vincenzo');
});

test('parseSearchResults: usa el alt del póster si el <a> no tiene title', () => {
  const html = '<a href="https://doramaexpress.com/serie/agente-kim-reactivado/"><img alt="Agente Kim reactivado" src="x.jpg"></a>';
  const out = wp.parseSearchResults(html, DEX);
  assert.equal(out[0].title, 'Agente Kim reactivado');
});

test('filterOwnEpisodes: descarta episodios de otras series de la ficha', () => {
  const page = `
    <h1>Vincenzo</h1>
    <div>Episodios 20</div>
    <a href="https://doramaexpress.com/episodio/dead-end-job-1x3/">1x03</a>
    <a href="https://doramaexpress.com/episodio/vincenzo-1x3/">1x03</a>`;
  const info = wp.parseDetail(page, DEX);
  const own = wp.filterOwnEpisodes(info.episodes, DEX, 'vincenzo');
  assert.equal(own.length, 20);
  assert.ok(own.every((e) => !e.url || e.url.includes('/vincenzo-1x3/')));
  // sin enlaces propios se queda el mapa tal cual
  const extra = [{ season: 1, episode: 1, url: 'https://doramaexpress.com/episodio/otra-1x1/' }];
  assert.equal(wp.filterOwnEpisodes(extra, DEX, 'vincenzo').length, 1);
});
