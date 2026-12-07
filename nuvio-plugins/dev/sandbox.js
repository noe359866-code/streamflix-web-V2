#!/usr/bin/env node
/**
 * dev/sandbox.js — ejecuta cada provider en QuickJS (el motor real de Nuvio).
 *
 *   npm run sandbox
 *
 * Node sí tiene `atob`, `Buffer`, `TextDecoder`… así que las pruebas normales
 * no ven los fallos que aparecen en el teléfono. Este script carga el bundle
 * dentro de quickjs-emscripten con la API mínima que expone Nuvio (fetch,
 * console, setTimeout) y sin atob/Buffer/process, y comprueba que:
 *
 *   · el módulo evalúa y exporta getStreams/getSubtitles;
 *   · getStreams(tmdbId, "movie") y (…, "tv", 1, 1) resuelven un array aunque
 *     `fetch` devuelva 404 (nunca lanzan, nunca se quedan colgados);
 *   · cada stream que llegue trae name/title/url/quality y sus tipos.
 *
 * Es una dependencia de desarrollo: si quickjs-emscripten no está instalado, el
 * script avisa y sale con 0 para no bloquear a quien solo quiere `npm test`.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

function loadQuickJS() {
  try {
    return require("quickjs-emscripten");
  } catch (err) {
    console.log("quickjs-emscripten no está instalado: se omite la prueba de sandbox.");
    console.log("  Instálalo con: npm install (ya está en devDependencies)");
    return null;
  }
}

const providers = fs
  .readdirSync(path.join(ROOT, "providers"))
  .filter((file) => file.endsWith(".js"))
  .sort();

async function runOne(QuickJS, file, tmdbId, mediaType, season, episode) {
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(96 * 1024 * 1024);
  runtime.setMaxStackSize(1024 * 1024);
  const vm = runtime.newContext();

  const logs = [];
  const consoleObj = vm.newObject();
  vm.setProp(
    consoleObj,
    "log",
    vm.newFunction("log", (...args) => {
      try {
        logs.push(args.map((arg) => vm.dump(arg)).join(" "));
      } catch (err) {
        logs.push("?");
      }
    })
  );
  vm.setProp(vm.global, "console", consoleObj);

  const timers = [];
  vm.setProp(
    vm.global,
    "setTimeout",
    vm.newFunction("setTimeout", (fn) => {
      timers.push(fn.dup());
      return vm.newNumber(timers.length);
    })
  );
  vm.setProp(vm.global, "clearTimeout", vm.newFunction("clearTimeout", () => vm.undefined));

  // fetch sin red: 404 con cuerpo vacío, como un sitio caído.
  vm.setProp(
    vm.global,
    "fetch",
    vm.newFunction("fetch", (urlHandle) => {
      const url = String(vm.dump(urlHandle));
      const promise = vm.newPromise();
      const response = vm.newObject();
      vm.setProp(response, "ok", vm.false);
      vm.setProp(response, "status", vm.newNumber(404));
      vm.setProp(response, "url", vm.newString(url));
      vm.setProp(
        response,
        "text",
        vm.newFunction("text", () => {
          const textPromise = vm.newPromise();
          textPromise.resolve(vm.newString(""));
          return textPromise.handle;
        })
      );
      const headers = vm.newObject();
      vm.setProp(headers, "get", vm.newFunction("get", () => vm.null));
      vm.setProp(response, "headers", headers);
      promise.resolve(response);
      return promise.handle;
    })
  );

  const source = fs.readFileSync(path.join(ROOT, "providers", file), "utf8");
  const wrapped = `(function(){\nvar module = { exports: {} };\nvar exports = module.exports;\n${source}\n;return module.exports;\n})()`;
  const evaluated = vm.evalCode(wrapped, `providers/${file}`);
  if (evaluated.error) {
    const message = JSON.stringify(vm.dump(evaluated.error));
    evaluated.error.dispose();
    vm.dispose();
    return { error: `no evalúa: ${message}` };
  }

  const exportsHandle = evaluated.value;
  const getStreams = vm.getProp(exportsHandle, "getStreams");
  if (getStreams === 0) {
    vm.dispose();
    return { error: "no exporta getStreams" };
  }

  const args = [vm.newString(String(tmdbId)), vm.newString(mediaType)];
  if (mediaType === "tv") args.push(vm.newNumber(season || 1), vm.newNumber(episode || 1));
  const called = vm.callFunction(getStreams, vm.undefined, args);
  if (called.error) {
    const message = JSON.stringify(vm.dump(called.error));
    called.error.dispose();
    vm.dispose();
    return { error: `getStreams lanzó: ${message}` };
  }

  let state = vm.getPromiseState(called.value);
  let rounds = 0;
  while (state.type === "pending" && rounds < 500) {
    rounds += 1;
    runtime.executePendingJobs();
    if (timers.length) {
      const timer = timers.shift();
      try {
        const result = vm.callFunction(timer, vm.undefined, []);
        if (result.error) result.error.dispose();
        else result.value.dispose();
      } catch (err) {
        /* el timer puede lanzar dentro del sandbox: no importa aquí */
      }
      timer.dispose();
    }
    state = vm.getPromiseState(called.value);
  }

  let outcome;
  if (state.type === "fulfilled") {
    const value = vm.dump(state.value);
    state.value.dispose();
    if (!Array.isArray(value)) {
      outcome = { error: `getStreams no devolvió un array (${typeof value})` };
    } else {
      const bad = value.filter(
        (stream) =>
          !stream ||
          typeof stream.name !== "string" ||
          typeof stream.title !== "string" ||
          typeof stream.url !== "string" ||
          typeof stream.quality !== "string"
      );
      outcome = {
        streams: value.length,
        bad: bad.length,
        types: value.map((stream) => stream.type).filter(Boolean),
        logs,
      };
    }
  } else if (state.type === "rejected") {
    const reason = vm.dump(state.error);
    state.error.dispose();
    outcome = { error: `getStreams rechazó: ${JSON.stringify(reason)}` };
  } else {
    outcome = { error: `la promesa no resolvió en ${rounds} rondas` };
  }

  vm.dispose();
  return outcome;
}

(async () => {
  const mod = loadQuickJS();
  if (!mod) return;
  const QuickJS = await mod.getQuickJS();

  const cases = [
    { label: "movie", args: ["550", "movie"] },
    { label: "tv 1x1", args: ["1399", "tv", 1, 1] },
  ];

  let failures = 0;
  for (const file of providers) {
    const results = [];
    for (const testCase of cases) {
      const result = await runOne(QuickJS, file, ...testCase.args);
      if (result.error) {
        failures += 1;
        results.push(`${testCase.label}: ✖ ${result.error}`);
      } else {
        results.push(
          `${testCase.label}: ✔ ${result.streams} streams${result.bad ? ` (${result.bad} mal formados)` : ""}`
        );
        if (result.bad) failures += 1;
      }
    }
    console.log(`  ${file}`);
    for (const line of results) console.log(`    ${line}`);
  }

  if (failures) {
    console.error(`\n${failures} fallo(s) en QuickJS.`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${providers.length} providers ejecutan en QuickJS sin atob/Buffer.`);
})().catch((err) => {
  console.error("sandbox:", err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
