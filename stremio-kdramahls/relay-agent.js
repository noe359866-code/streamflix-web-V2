#!/usr/bin/env node
'use strict';

/**
 * Agente doméstico del relay.
 *
 * Ejecuta EN TU CASA las peticiones que el addon (alojado en BeamUp/Render,
 * IP de datacenter) no puede hacer porque Cloudflare lo desafía. El addon te
 * las manda por *long-poll*, tú las haces con tu IP residencial y le devuelves
 * el HTML/JSON. No abre ningún puerto ni necesita IP fija ni abrir el router:
 * todas las conexiones salen de tu equipo hacia el addon.
 *
 * Uso:
 *
 *   node relay-agent.js --server=https://<id>-kdrama-hls.baby-beamup.club --token=SECRETO
 *
 *   # o por variables de entorno
 *   RELAY_SERVER=https://… RELAY_TOKEN=… node relay-agent.js
 *
 * Opciones:
 *   --server <url>     URL pública del addon (obligatoria)
 *   --token <secreto>  el mismo RELAY_TOKEN configurado en el hosting
 *   --concurrency <n>  peticiones simultáneas (por defecto 4)
 *   --check            solo comprobar conexión + IP de salida y salir
 *   --quiet            silencio (solo errores)
 *
 * Deja esto corriendo mientras ves series. Si lo cierras, el addon vuelve
 * automáticamente a usar la IP del hosting (sin romperse).
 */

const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log(help());
  process.exit(0);
}

const SERVER = String(args.server || process.env.RELAY_SERVER || '').replace(/\/+$/, '');
const TOKEN = String(args.token || process.env.RELAY_TOKEN || '').trim();
const CONCURRENCY = Math.max(1, Math.min(12, Number(args.concurrency || process.env.RELAY_CONCURRENCY) || 4));
const QUIET = !!args.quiet;
const MAX_BODY = 4_000_000;
const POLL_WAIT = 25000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';


function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 2) { out[a.slice(2, eq)] = a.slice(eq + 1); continue; } // --server=https://…
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

function log(...a) {
  if (!QUIET) console.log(...a);
}

function help() {
  return [
    'Agente doméstico · K-Drama HLS',
    '',
    '  node relay-agent.js --server=<url-del-addon> --token=<RELAY_TOKEN>',
    '',
    '  --server       URL pública del addon (…/manifest.json sin el path)',
    '  --token        secreto compartido (RELAY_TOKEN del hosting)',
    '  --concurrency  peticiones simultáneas (1-12, por defecto 4)',
    '  --check        comprobar conexión con el addon y salir',
    '  --quiet        sin logs de cada trabajo',
  ].join('\n');
}

let stopping = false;
process.on('SIGINT', () => { stopping = true; log('\n· cerrando agente…'); });
process.on('SIGTERM', () => { stopping = true; });

function auth(url) {
  const u = new URL(url);
  u.searchParams.set('token', TOKEN);
  return u.toString();
}

async function call(path, init = {}) {
  const res = await fetch(auth(SERVER + path), init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}${json && json.error ? ` · ${json.error}` : ''}`);
    e.status = res.status;
    throw e;
  }
  return json || {};
}

/** IP pública con la que el addon verá las peticiones: debe ser la de tu casa. */
async function egressIp() {
  const urls = ['https://api.ipify.org?format=json', 'https://ifconfig.co/json'];
  for (const u of urls) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      const t = await r.text();
      let j = null;
      try { j = JSON.parse(t); } catch (_) {}
      const ip = (j && (j.ip || (j.ip_addr))) || t.trim();
      if (ip && /^[0-9a-f.:]+$/i.test(ip)) return ip;
    } catch (_) {}
  }
  return '';
}

async function pollOnce() {
  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch (_) {} }, POLL_WAIT + 15000);
  try {
    const json = await call(`/relay/poll?wait=${POLL_WAIT}`, {
      headers: { 'User-Agent': `kdrama-relay-agent/1.0`, Accept: 'application/json' },
      signal: controller.signal,
    });
    return json.job || null;
  } finally {
    clearTimeout(timer);
  }
}

async function runJob(job) {
  const headers = {};
  for (const [k, v] of Object.entries(job.headers || {})) {
    if (k && v != null) headers[k] = String(v);
  }
  if (!headers['User-Agent'] && !headers['user-agent']) headers['User-Agent'] = UA;

  const init = {
    method: job.method || 'GET',
    headers,
    redirect: job.redirect === 'follow' ? 'follow' : 'manual',
    signal: AbortSignal.timeout(Math.max(1000, Number(job.timeoutMs) || 15000)),
  };
  if (init.method !== 'GET' && init.method !== 'HEAD' && job.body) init.body = job.body;

  const res = await fetch(job.url, init);
  const ctype = String(res.headers.get('content-type') || '').toLowerCase();
  const media = /^(video|audio)\/|octet-stream/.test(ctype);

  const out = [];
  try {
    for (const [k, v] of res.headers) {
      const name = k.toLowerCase();
      if (name === 'set-cookie') continue; // se añaden aparte, una por una
      out.push([k, v]);
    }
  } catch (_) {}
  try {
    const many = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const c of many) out.push(['set-cookie', c]);
  } catch (_) {}

  let body = '';
  if (!media && ![301, 302, 303, 307, 308].includes(res.status)) {
    body = await res.text();
    if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY);
  }

  return {
    id: job.id,
    status: res.status,
    url: res.url || job.url,
    headers: out,
    body,
    contentType: ctype,
  };
}

async function postResult(payload) {
  await call('/relay/result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'kdrama-relay-agent/1.0' },
    body: JSON.stringify(payload),
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  log('');
  log('  Agente doméstico · K-Drama HLS');
  log(`  Addon: ${SERVER}`);
  const ip = await egressIp();
  if (ip) log(`  IP de salida: ${ip}  (debe ser tu IP de casa, no la del hosting)`);
  log('  Ctrl+C para parar · sin este proceso el addon usa la IP del hosting');
  log('');

  let inflight = 0;
  let backoff = 1000;
  const active = new Set();

  while (!stopping) {
    if (inflight >= CONCURRENCY) {
      await Promise.race(active);
      continue;
    }
    let job = null;
    try {
      job = await pollOnce();
      backoff = 1000;
    } catch (e) {
      if (stopping) break;
      const msg = e.status === 401
        ? 'token incorrecto (RELAY_TOKEN del hosting y --token deben coincidir)'
        : e.message;
      log(`  ! ${msg} · reintento en ${Math.round(backoff / 1000)} s`);
      await sleep(backoff);
      backoff = Math.min(15000, backoff * 2);
      continue;
    }
    if (!job) continue;

    inflight += 1;
    const t0 = Date.now();
    const task = (async () => {
      try {
        const payload = await runJob(job);
        await postResult(payload);
        log(`  · ${payload.status} ${short(job.url)}  ${Date.now() - t0} ms`);
      } catch (e) {
        const msg = e && e.name === 'TimeoutError' ? 'timeout' : (e && e.message) || 'error';
        log(`  ! ${short(job.url)}: ${msg}`);
        try { await postResult({ id: job.id, error: msg }); } catch (_) {}
      }
    })().finally(() => {
      inflight -= 1;
      active.delete(task);
    });
    active.add(task);
  }

  await Promise.allSettled([...active]);
}

function short(u) {
  const s = String(u || '');
  return s.length > 90 ? `${s.slice(0, 87)}…` : s;
}

if (require.main === module) {
  if (!SERVER) {
    console.error('Falta --server (URL pública del addon). Ejemplo:\n  node relay-agent.js --server=https://abc-kdrama-hls.baby-beamup.club --token=SECRETO');
    process.exit(2);
  }
  if (!TOKEN || TOKEN.length < 8) {
    console.error('Falta --token (el RELAY_TOKEN configurado en el hosting, ≥8 caracteres).');
    process.exit(2);
  }
  if (args.check) {
    (async () => {
      const ip = await egressIp();
      console.log(`IP de salida: ${ip || '(no se pudo comprobar)'}`);
      try {
        const st = await call('/relay/poll?wait=1000');
        console.log(`Addon: OK · token correcto · agente registrado (online=${!!st && st.job === null ? true : 'sí'})`);
      } catch (e) {
        if (e.status === 401) console.log('Addon: el hosting rechaza el token (RELAY_TOKEN distinto)');
        else if (e.status === 503) console.log('Addon: relay DESACTIVADO en el hosting (falta RELAY_TOKEN)');
        else console.log(`Addon: ${e.message}`);
      }
    })();
  } else {
    main().catch((e) => {
      console.error('Agente detenido:', (e && e.message) || e);
      process.exit(1);
    });
  }
}

module.exports = { runJob };
