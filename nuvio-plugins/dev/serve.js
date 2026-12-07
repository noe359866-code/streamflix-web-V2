#!/usr/bin/env node
/**
 * dev/serve.js — sirve el repo de plugins para el "Plugin Tester" de Nuvio.
 *
 *   node dev/serve.js            # http://0.0.0.0:3000/manifest.json
 *   PORT=8080 node dev/serve.js
 *
 * El teléfono y la compu deben estar en la misma red; en Nuvio:
 * Ajustes → Developer → Plugin Tester y pega
 *   http://<IP-DE-TU-COMPU>:3000/manifest.json
 */

const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.env.PORT || 3000);

const TYPES = {
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(String(req.url || "/").split("?")[0]);
  const relative = pathname === "/" ? "/manifest.json" : pathname;
  const file = path.join(ROOT, path.normalize(relative).replace(/^(\.\.[/\\])+/, ""));

  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`404 ${relative}\n`);
    return;
  }

  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-cache",
  });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Nuvio plugins en http://0.0.0.0:${PORT}`);
  console.log(`  manifest: http://localhost:${PORT}/manifest.json`);
  console.log("En el Plugin Tester usa la IP de tu compu en la misma red.");
});
