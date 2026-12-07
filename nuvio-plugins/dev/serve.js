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

/** Solo se sirve lo que Nuvio necesita: manifest y providers compilados. */
const ALLOWED = [/^\/manifest\.json$/, /^\/providers\/[A-Za-z0-9._-]+\.js$/, /^\/README\.md$/];

/**
 * Convierte la ruta de la petición en un archivo dentro de ROOT.
 * Devuelve null si la ruta sale del repo o no está permitida: antes
 * `GET /../../etc/passwd` o `/../package.json` servían cualquier archivo.
 */
function resolveFile(rawUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(String(rawUrl || "/").split("?")[0].split("#")[0]);
  } catch (err) {
    return null; // %-escape inválido
  }
  if (pathname === "/") pathname = "/manifest.json";
  if (pathname.indexOf("\0") !== -1) return null;
  if (!ALLOWED.some((rule) => rule.test(pathname))) return null;

  const file = path.join(ROOT, path.normalize(pathname));
  const inside = file === ROOT || file.startsWith(ROOT + path.sep);
  if (!inside) return null;
  return file;
}

const server = http.createServer((req, res) => {
  const pathname = String(req.url || "/").split("?")[0];
  const file = resolveFile(req.url);

  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`404 ${pathname}\n`);
    return;
  }

  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-cache",
  });
  fs.createReadStream(file).pipe(res);
});

// Solo se abre el puerto al ejecutar el script: las pruebas lo importan para
// comprobar resolveFile() y no deben quedarse con un servidor vivo.
if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Nuvio plugins en http://0.0.0.0:${PORT}`);
    console.log(`  manifest: http://localhost:${PORT}/manifest.json`);
    console.log("En el Plugin Tester usa la IP de tu compu en la misma red.");
  });
}

module.exports = { server, resolveFile, PORT };
