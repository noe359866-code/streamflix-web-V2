'use strict';

/**
 * Servidor HTTP del addon.
 *   PORT=7000 node server.js
 */

const { serveHTTP } = require('stremio-addon-sdk');
const { builder } = require('./addon');

const PORT = Number(process.env.PORT || 7000);

serveHTTP(builder.getInterface(), { port: PORT });

console.log('');
console.log('  ╔══════════════════════════════════════════╗');
console.log('  ║   K-Drama HLS · Addon Stremio            ║');
console.log('  ║   Solo streams HLS (.m3u8)               ║');
console.log('  ╚══════════════════════════════════════════╝');
console.log('');
console.log(`  Manifiesto: http://127.0.0.1:${PORT}/manifest.json`);
console.log('  Pégalo en Stremio > Addons > Pegar URL del addon');
console.log('');
