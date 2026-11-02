'use strict';

/**
 * Extracción de embeds de una página de episodio.
 *
 * Las webs de doramas cambian de wrapper cada pocas semanas (iframe directo,
 * `data-player`, JSON de Next.js, wrappers con la URL en base64…), así que en
 * vez de un patrón por web se combinan varias pasadas y se deja que
 * `resolvers.js` decida qué se puede convertir en `.m3u8`.
 */

const { absoluteUrl } = require('./util');

// Hosts que son reproductores: si aparecen como enlace suelto, son candidatos.
const PLAYER_HOSTS = new RegExp([
  'filemoon', 'earnvids', 'streamhg', 'streamwish', 'vidhide', 'voe\\.', 'ok\\.ru', 'okru',
  'uqload', 'luluvdo', 'lulustream', 'doodstream', 'dood\\.', 'mixdrop', 'byse', 'streamtape',
  'streamsilk', 'listeamed', 'playerwish', 'sbembed', 'embedshortener', 'dailymotion',
  'vimeo', 'yourupload', 'mp4upload', 'upstream', 'vidmoly', 'streamsb', 'streamhide',
  'vinovo', 'mojav', 'do7go', 'cybervynx', 'hgcloud', 'embedwish', 'swish', 'ds2play',
  'bysesukior', 'trembed', 'fastream', 'vidara',
  'hglink', 'vibuxer', 'minochinos', 'dintezuvio',
  'dsembed', 'streamplay', 'filelions', 'mixdrp', 'vidsrc', 'supervideo', 'waaw',
].join('|'), 'i');

const SKIP_URL = /(google|gstatic|doubleclick|googletagmanager|google-analytics|facebook|twitter|telegram|whatsapp|instagram|tiktok|cloudflare|cdn-cgi)/i;

// Dominios de las propias webs de doramas: nunca son embeds.
const SITE_URL = /\/\/(?:[a-z0-9-]+\.)*(?:doramasflix|doramasia|tudorama|doramasyt|asialiveaction|doramasgo)\./i;

/**
 * @param {string} html
 * @param {string} [pageUrl] base para resolver URLs relativas
 * @returns {Array<{url: string, via: string}>}
 */
function extractEmbeds(html, pageUrl = '') {
  // Muchas webs meten las URLs dentro de strings de JS: https:\/\/host\/ruta
  const s = String(html || '').replace(/\\\//g, '/').replace(/\\"/g, '"');
  const out = [];
  const seen = new Set();

  const push = (raw, via) => {
    let u = String(raw || '').trim().replace(/^&quot;|&quot;$/g, '').replace(/[),.;]+$/, '');
    if (!u) return;
    // Las rutas relativas ("/api/embed/…") se resuelven contra la página
    u = absoluteUrl(u, pageUrl) || u;
    if (!/^https?:\/\//i.test(u)) return;
    if (seen.has(u) || SKIP_URL.test(u)) return;
    // Los endpoints de descarga del propio sitio SÍ son candidatos: redirigen
    // al reproductor (cdn.<sitio>/esp/download-2.php?id=…).
    const isDownload = /\/download(?:-\d+)?\.php\?id=/i.test(u);
    // Endpoints propios que devuelven el embed (builds nuevas de Next.js)
    const isApi = /\/(?:api|embed|player|server|video)(?:\/|\?|$)/i.test(u);
    if (!isDownload && !isApi && SITE_URL.test(u)) return;
    // Mismo host que la página: es navegación del sitio, salvo API/descargas
    if (!isDownload && !isApi && pageUrl) {
      try {
        if (new URL(u).host === new URL(pageUrl).host) return;
      } catch (_) {}
    }
    seen.add(u);
    out.push({ url: u, via });
  };

  let m;

  // 1) iframes / video / source
  for (const re of [
    /<iframe\b[^>]*\bsrc=["']([^"']+)/gi,
    /<(?:video|source)\b[^>]*\bsrc=["']([^"']+)/gi,
  ]) {
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1], 'tag');
  }

  // 2) atributos data-* con URL
  {
    const re = /data-(?:player|url|src|video|iframe|embed|link|file|source|video-url)=["']([^"']+)["']/gi;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1], 'data');
  }

  // 3) JSON embebido: link / url / file / src / embed / iframe / server.
  //    Algunas webs (builds nuevas de Next.js) devuelven rutas relativas que el
  //    cliente pide por AJAX para obtener el embed: también sirven.
  {
    const re = /["'](?:link|url|file|src|embed|iframe|server|servers|player)["']\s*:\s*["'](https?:[^"']+|\/(?:api|embed|player|server|video)[^"']*)["']/gi;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[1], 'json');
  }

  // 4) Cualquier URL absoluta a un reproductor conocido
  {
    const re = /https?:\/\/[^\s"'<>\\]+/gi;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) {
      if (PLAYER_HOSTS.test(m[0])) push(m[0], 'known');
    }
  }

  // 5) Endpoints de descarga que redirigen al host (cdn.*/download-N.php?id=)
  {
    const re = /https?:\/\/[^\s"'<>\\]*\/download(?:-\d+)?\.php\?id=[A-Za-z0-9_-]+/gi;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(s)) !== null) push(m[0], 'download');
  }

  return out.slice(0, 16);
}

module.exports = { extractEmbeds, PLAYER_HOSTS, SKIP_URL };
