#!/usr/bin/env node
/**
 * build.js — empaqueta cada plugin de plugins/ en providers/ con esbuild.
 *
 * Por qué: Nuvio ejecuta el provider en Hermes/QuickJS, que NO soporta
 * `async/await` escrito a mano dentro de plugins. esbuild con target es2016
 * convierte cada `async` en un generador envuelto en __async() (lo que hace el
 * resto de repos de la comunidad).
 *
 * Uso:
 *   node build.js            # compila todos
 *   node build.js flixlatam  # compila uno
 *   node build.js --check    # verifica que no quede async/await en la salida
 *   node build.js --watch    # recompila al cambiar (proceso vivo)
 */

const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const SRC = path.join(ROOT, "plugins");
const OUT = path.join(ROOT, "providers");

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith("--"));
const names = args.filter((a) => !a.startsWith("--"));

function listProviders() {
  return fs
    .readdirSync(SRC)
    .filter((f) => f.endsWith(".js") && !f.startsWith("_"))
    .map((f) => f.replace(/\.js$/, ""));
}

function buildOne(name, minify) {
  const entry = path.join(SRC, `${name}.js`);
  if (!fs.existsSync(entry)) {
    console.error(`✖ plugins/${name}.js no existe`);
    return Promise.resolve(false);
  }
  return esbuild
    .build({
      entryPoints: [entry],
      bundle: true,
      format: "cjs",
      target: "es2016",
      platform: "neutral",
      outfile: path.join(OUT, `${name}.js`),
      minify: !!minify,
      legalComments: "none",
      logLevel: "warning",
      banner: {
        js: `/* ${name} — plugin de Nuvio. Generado por build.js, no editar a mano. */`,
      },
    })
    .then(() => {
      const out = fs.readFileSync(path.join(OUT, `${name}.js`), "utf8");
      const size = (out.length / 1024).toFixed(1);
      const hasAsync = /(^|[^\w$])async\s+function|=>\s*\{?\s*await\b|\bawait\b/.test(out);
      console.log(`✔ providers/${name}.js  ${size} kB${hasAsync ? "  ⚠️ async/await detectado" : ""}`);
      return !hasAsync;
    })
    .catch((err) => {
      console.error(`✖ ${name}:`, err.message);
      return false;
    });
}

async function main() {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const targets = names.length ? names : listProviders();
  let ok = true;
  for (const name of targets) {
    ok = (await buildOne(name, flags.includes("--minify"))) && ok;
  }
  if (flags.includes("--check") && !ok) process.exitCode = 1;
  if (flags.includes("--watch")) {
    console.log("👀 watch: esperando cambios en plugins/ (Ctrl+C para salir)");
    let timer = null;
    fs.watch(SRC, { recursive: false }, (event, file) => {
      if (!file || !file.endsWith(".js")) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const name = file.replace(/\.js$/, "");
        console.log(`↻ ${file}`);
        await buildOne(name, false);
      }, 150);
    });
  }
}

main();
