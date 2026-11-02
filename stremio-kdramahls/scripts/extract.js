#!/usr/bin/env node
'use strict';

/**
 * CLI del extractor HLS/MP4 de Hydra (fuentes nuevas + reproductores embebidos).
 *
 *   node scripts/extract.js "https://…/capitulo/…"
 *   node scripts/extract.js "https://…/pelicula/…" --format mp4 --json
 *   node scripts/extract.js "https://…/anime/…" --season=1 --episode=12 --deep=1
 *   node scripts/extract.js "https://…/e/movie?tmdb=550&view_key=…" --deep-budget 6
 *   node scripts/extract.js --provider mdh --query "renegade immortal" --episode 164
 *   npm run extract -- "https://…/capitulo/…" --format hls
 *
 * También acepta un `.m3u8`/`.mp4` suelto (lo devuelve sin descargar nada) y
 * la URL de un reproductor/iframe de terceros. No usa IMDb ni el catálogo.
 */

const { installProxy } = require('../lib/proxy');
installProxy();
const extractor = require('../lib/extractor');

const VALUE_FLAGS = new Set([
  'provider', 'query', 'season', 'episode', 'format', 'budget', 'audio', 'deep',
  'deepBudget', 'timeout',
]);
const BOOL_FLAGS = new Set(['movie', 'json', 'help', 'reveal', 'probe']);
const ALIASES = { p: 'provider', q: 'query', s: 'season', e: 'episode', f: 'format', j: 'json' };

function help() {
  return `Extractor HLS/MP4 · Hydra

Uso:
  node scripts/extract.js <URL> [opciones]
  node scripts/extract.js --provider <mdh|ppd|ad23> --query "título" [opciones]

Opciones:
  --provider, -p <clave>   mdh (Mundo Donghua), ppd (PelisPedia) o ad23 (AnimeD23)
  --query, -q <texto>      buscar por título y extraer la primera ficha
  --season, -s <n>         temporada (por defecto 1 o la de la URL)
  --episode, -e <n>        episodio (por defecto 1 o el de la URL)
  --movie                  tratar la ficha como película
  --format, -f <tipo>      all | hls | mp4 (por defecto all)
  --deep=0                 no abrir las páginas de los reproductores/iframes
  --deep-budget <n>        máximo de páginas del scraper de embeds (1-12, por defecto 6)
  --timeout <ms>           tiempo por página del scraper (por defecto 12000)
  --budget <ms>            tiempo máximo (por defecto 35000)
  --audio <etiqueta>       audio a etiquetar en los resultados
  --json, -j               imprimir el JSON completo (incluye diagnóstico)
  --reveal                 mostrar también el diagnóstico interno en texto
  --help, -h               esta ayuda

Ejemplos:
  npm run extract -- "https://www.mundodonghua.com/ver/renegade-immortal/164"
  npm run extract -- "https://pelispedia.is/pelicula/matrix/" --format mp4 --json
  npm run extract -- "https://vimeus.com/e/movie?tmdb=550&view_key=…" --reveal
  npm run extract -- --provider ad23 --query "black clover" --episode 12

Equivale a GET /extract?url=… del addon desplegado. Los reproductores embebidos
compatibles se abren con cabeceras de iframe y se recorren sin ejecutar su JS.
`;
}

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i] || '');
    if (!a.startsWith('-')) { pos.push(a); continue; }
    const raw = a.replace(/^-+/, '');
    const eq = raw.indexOf('=');
    const key = ALIASES[eq >= 0 ? raw.slice(0, eq) : raw] || (eq >= 0 ? raw.slice(0, eq) : raw);
    let value = eq >= 0 ? raw.slice(eq + 1) : undefined;
    if (value === undefined && VALUE_FLAGS.has(key)) {
      const next = argv[i + 1];
      if (next !== undefined && !String(next).startsWith('-')) { value = next; i += 1; }
    }
    if (BOOL_FLAGS.has(key)) opts[key] = value === undefined ? true : !/^(0|false|no|off)$/i.test(value);
    else opts[key] = value === undefined ? true : value;
  }
  return { pos, opts };
}

function line(r) {
  const ext = String(r.ext || (r.format === 'hls' ? 'm3u8' : 'mp4')).toUpperCase();
  const bits = [ext, r.quality || 'Auto', r.audio || '', r.server || ''].filter(Boolean).join(' · ');
  return `  [${bits}]\n  ${r.url}\n  ${JSON.stringify(r.headers || {})}`;
}

async function main() {
  const { pos, opts } = parseArgs(process.argv.slice(2));
  if (opts.help || (!pos.length && !opts.query)) {
    process.stdout.write(help());
    return;
  }

  const format = ['hls', 'mp4'].includes(String(opts.format || 'all')) ? String(opts.format) : 'all';
  const common = {
    season: opts.season,
    episode: opts.episode,
    movie: !!opts.movie,
    format,
    deep: !/^(0|false|no|off)$/i.test(String(opts.deep ?? '1')),
    budgetMs: Number(opts.budget) || 35000,
    deepBudget: Math.min(12, Math.max(1, Number(opts.deepBudget) || 6)),
    timeoutMs: Math.min(20000, Math.max(2000, Number(opts.timeout) || 12000)),
    audio: opts.audio || '',
    probe: !!opts.probe,
  };

  let result;
  if (opts.query) {
    result = await extractor.extractFromQuery(opts.provider || 'mdh', opts.query, common);
  } else {
    result = await extractor.extractFromUrl(pos[0], common);
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const provider = result.provider
      ? `${result.provider.label} (${result.provider.key})`
      : 'desconocido';
    process.stdout.write(`\nExtractor HLS/MP4 · ${provider}\n`);
    process.stdout.write(`Entrada : ${result.input || opts.query}\n`);
    process.stdout.write(`Pedido  : ${JSON.stringify(result.requested)}\n`);
    process.stdout.write(`HLS     : ${result.hls.length}\n`);
    for (const r of result.hls) process.stdout.write(`${line(r)}\n`);
    process.stdout.write(`MP4     : ${result.mp4.length}\n`);
    for (const r of result.mp4) process.stdout.write(`${line(r)}\n`);
    if (!result.ok) process.stdout.write(`\nSin enlaces: ${result.error || 'motivo desconocido'}\n`);
    if (opts.reveal) {
      process.stdout.write(`\nDiagnóstico:\n${JSON.stringify(result.diag, null, 2)}\n`);
    }
    process.stdout.write('\n');
  }
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((e) => {
  console.error('[extractor]', e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
