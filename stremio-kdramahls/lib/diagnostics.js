'use strict';

/**
 * Página `/diagnostico`: comprueba el despliegue DESDE EL NAVEGADOR del usuario.
 *
 * Sirve para separar los dos problemas que se confunden todo el tiempo:
 *
 *   - **El host no responde** (BeamUp muestra "Host Error"): el contenedor está
 *     dormido, arrancando o caído. No es un fallo del addon: si `/health` falla
 *     aquí, Stremio tampoco puede pedir streams.
 *   - **El host responde pero no hay enlaces**: entonces sí es el pipeline, y
 *     `/debug/<imdb>` dice en qué paso se quedó.
 *
 * Todo se ejecuta en el navegador contra el mismo origen que sirve la página
 * (no hay CORS ni depende de que el sandbox tenga red). No toca las webs de
 * origen: eso lo hace `/debug`.
 */

/** Presupuesto que usamos para parecernos a Stremio (que corta pronto). */
const STREAM_PROBE_MS = 12000;

function page({ version, base }) {
  const sample = [
    ['Película', '/stream/movie/tt0133093.json', 'Matrix'],
    ['Serie', '/stream/series/tt0944947:1:1.json', 'Juego de tronos T1E1'],
  ];

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Diagnóstico · Hydra</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
         background: radial-gradient(circle at 20% 0%, #1d2440, #0a0c14 60%); color: #e8ecf5;
         min-height: 100vh; padding: 40px 18px; }
  main { max-width: 820px; margin: 0 auto; }
  h1 { font-size: 26px; margin: 0 0 4px; letter-spacing: -.02em; }
  .sub { color: #8792a8; font-size: 14px; margin: 0 0 22px; }
  .card { background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.1);
          border-radius: 16px; padding: 20px; margin-bottom: 16px; }
  .row { display: flex; gap: 12px; align-items: flex-start; padding: 10px 0;
         border-bottom: 1px solid rgba(255,255,255,.07); }
  .row:last-child { border-bottom: 0; }
  .badge { flex: 0 0 auto; font-size: 11px; font-weight: 800; letter-spacing: .06em;
           padding: 3px 9px; border-radius: 999px; text-transform: uppercase; }
  .ok { background: rgba(46,160,67,.18); color: #7ee787; border: 1px solid rgba(46,160,67,.5); }
  .warn { background: rgba(210,153,34,.18); color: #f0c674; border: 1px solid rgba(210,153,34,.5); }
  .bad { background: rgba(248,81,73,.18); color: #ff9b95; border: 1px solid rgba(248,81,73,.5); }
  .run { background: rgba(88,166,255,.15); color: #9fd0ff; border: 1px solid rgba(88,166,255,.5); }
  .name { font-weight: 650; }
  .note { color: #9aa6bd; font-size: 13px; margin-top: 3px; line-height: 1.5; }
  code, pre, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
  pre { background: #0b1120; border: 1px solid rgba(255,255,255,.1); border-radius: 10px;
        padding: 12px; overflow: auto; max-height: 320px; color: #b9c7de; margin: 10px 0 0; }
  a.btn, button { display: inline-block; padding: 10px 16px; border-radius: 10px; border: 0;
        background: #3b82f6; color: #fff; font-weight: 700; text-decoration: none;
        cursor: pointer; font-size: 14px; margin: 0 8px 8px 0; }
  button.ghost { background: rgba(255,255,255,.1); color: #cbd5e1; }
  input { background: #0c1220; border: 1px solid rgba(255,255,255,.15); color: #e8ecf5;
          border-radius: 10px; padding: 10px 12px; font-size: 14px; width: 220px; }
  .verdict { font-size: 15px; line-height: 1.6; }
  .muted { color: #7f8aa3; font-size: 12.5px; }
</style>
</head>
<body>
<main>
  <h1>Diagnóstico de Hydra</h1>
  <p class="sub">v${version} · ${base}</p>

  <div class="card">
    <div id="verdict" class="verdict">Ejecutando comprobaciones…</div>
    <div id="rows"></div>
    <div style="margin-top:16px">
      <button id="again">Repetir</button>
      <button id="copy" class="ghost">Copiar informe</button>
      <a class="btn" href="/">Volver</a>
    </div>
  </div>

  <div class="card">
    <div class="name">Probar un título concreto</div>
    <div class="note">ID de IMDb (con <code>:T:E</code> para series) o un ID de Kitsu/MAL/TMDB.</div>
    <p><input id="id" placeholder="tt0133093" value="tt0133093">
       <button id="probe">Probar</button></p>
    <pre id="extra">—</pre>
  </div>
</main>
<script>
(function () {
  var SAMPLES = ${JSON.stringify(sample)};
  var PROBE_MS = ${STREAM_PROBE_MS};
  var report = { checks: [], stamp: new Date().toISOString() };
  var rowsEl = document.getElementById('rows');
  var verdictEl = document.getElementById('verdict');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c];
    });
  }

  function add(name, state, note, raw) {
    var stateName = state === 'ok' ? 'OK' : state === 'warn' ? 'AVISO' : state === 'run' ? '…' : 'FALLO';
    report.checks.push({ name: name, state: state, note: note });
    var div = document.createElement('div');
    div.className = 'row';
    div.innerHTML = '<span class="badge ' + state + '">' + stateName + '</span>' +
      '<div><div class="name">' + esc(name) + '</div>' +
      '<div class="note">' + esc(note) + '</div>' +
      (raw ? '<pre>' + esc(raw) + '</pre>' : '') + '</div>';
    rowsEl.appendChild(div);
    return div;
  }

  function fetchJson(path, ms) {
    var t0 = Date.now();
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    var sep = path.indexOf('?') >= 0 ? '&' : '?';
    return fetch(path + sep + '_=' + Date.now(), { signal: ctrl.signal, cache: 'no-store' })
      .then(function (r) {
        return r.text().then(function (txt) {
          return { status: r.status, ms: Date.now() - t0, txt: txt };
        });
      })
      .catch(function (e) {
        return { status: 0, ms: Date.now() - t0, txt: '', error: String(e && e.message || e) };
      })
      .then(function (out) { clearTimeout(timer); return out; });
  }

  function parse(res) {
    try { return JSON.parse(res.txt); } catch (e) { return null; }
  }

  function run() {
    rowsEl.innerHTML = '';
    report.checks = [];
    verdictEl.textContent = 'Ejecutando comprobaciones…';
    var health;
    var manifest;

    fetchJson('/health', 15000).then(function (res) {
      var j = parse(res);
      if (res.status !== 200 || !j) {
        add('Host responde (/health)', 'bad',
          res.status === 0
            ? 'No se pudo conectar (' + (res.error || 'red') + '). Si al abrir la URL ves "Host Error", el contenedor de BeamUp está dormido, arrancando o caído: no es el addon. Espera ~30 s, recarga y, si no vuelve, vuelve a desplegar.'
            : 'HTTP ' + res.status + ' en ' + res.ms + ' ms: el host está sirviendo una página de error, no el addon.',
          res.txt ? res.txt.slice(0, 300) : '');
        verdictEl.innerHTML = '<strong style="color:#ff9b95">El addon no está en línea.</strong> ' +
          'Stremio no puede pedir streams a un host caído: primero hay que levantar el despliegue ' +
          '(<code>git push</code> a BeamUp o "Redeploy"), esperar a que <code>/health</code> responda y entonces reabrir el título en Stremio.';
        return null;
      }
      health = j;
      add('Host responde (/health)', 'ok',
        'HTTP 200 en ' + res.ms + ' ms · v' + j.version + ' · ' + j.sources + ' fuentes (' +
        j.activeSources + ' activas) · uptime ' + j.uptime + ' s', res.txt.slice(0, 400));
      if (res.ms > 3000) {
        add('Arranque en frío', 'warn',
          'La primera respuesta tardó ' + res.ms + ' ms: el host estaba suspendido. BeamUp ' +
          'duerme las apps sin tráfico y el primer golpe tarda ~30 s, más de lo que Stremio espera. ' +
          'Un ping externo cada 5 min a /health lo mantiene despierto.');
      }
      if (typeof j.uptime === 'number' && j.uptime < 120) {
        add('Contenedor recién arrancado', 'warn',
          'uptime ' + j.uptime + ' s: o se acaba de desplegar o se ha reiniciado solo. ' +
          'Si se reinicia sin que toques nada, mira los logs del despliegue.');
      }
      return fetchJson('/manifest.json', 15000);
    }).then(function (res) {
      if (!res) return null;
      var j = parse(res);
      if (res.status !== 200 || !j) {
        add('Manifiesto (/manifest.json)', 'bad', 'HTTP ' + res.status + ': Stremio no puede instalar el addon.', res.txt.slice(0, 300));
        return null;
      }
      manifest = j;
      var okStream = Array.isArray(j.resources) && j.resources.indexOf('stream') >= 0;
      var okId = j.id === 'com.streamflix.hydra';
      var same = !health || j.version === health.version;
      add('Manifiesto (/manifest.json)',
        okStream && okId ? (same ? 'ok' : 'warn') : 'bad',
        'id ' + j.id + ' · v' + j.version + ' · recursos [' +
        (Array.isArray(j.resources) ? j.resources.join(', ') : j.resources) + ']' +
        (okStream ? '' : ' · FALTA el recurso "stream": Stremio no pedirá enlaces') +
        (okId ? '' : ' · id inesperado') +
        (same ? '' : ' · el manifiesto y /health no coinciden: hay caché de borde, reinstala con ?v=' + j.version),
        res.txt.slice(0, 500));
      return Promise.all(SAMPLES.map(function (s) {
        return fetchJson(s[1], PROBE_MS).then(function (r) { return { sample: s, res: r }; });
      }));
    }).then(function (results) {
      if (!results) { finish(); return; }
      results.forEach(function (item) {
        var s = item.sample;
        var r = item.res;
        var j = parse(r);
        var list = (j && Array.isArray(j.streams)) ? j.streams : [];
        if (r.status === 0) {
          add('Streams · ' + s[0] + ' (' + s[2] + ')', 'bad',
            'Sin respuesta en ' + r.ms + ' ms (' + (r.error || 'timeout') + '). ' +
            'Si el presupuesto se agota, Stremio descarta la lista y parece que "no hay enlaces".');
          return;
        }
        if (j === null) {
          add('Streams · ' + s[0] + ' (' + s[2] + ')', 'bad',
            'HTTP ' + r.status + ' pero la respuesta no es JSON (¿página de error de BeamUp?)',
            r.txt.slice(0, 300));
          return;
        }
        var direct = list.filter(function (x) { return !!x.url; }).length;
        var external = list.length - direct;
        var state = list.length ? (r.ms > 9000 ? 'warn' : 'ok') : 'warn';
        add('Streams · ' + s[0] + ' (' + s[2] + ')', state,
          list.length + ' enlaces en ' + r.ms + ' ms (' + direct + ' reproducibles, ' +
          external + ' externos)' +
          (list.length === 0 ? ' · ninguna fuente devolvió nada para este título; prueba otro o revisa /debug' : '') +
          (r.ms > 9000 ? ' · tarda demasiado: Stremio puede cortar antes de pintarlos' : ''));
      });
      finish();
    }).catch(function (e) {
      add('Error inesperado', 'bad', String(e && e.message || e));
      finish();
    });
  }

  function finish() {
    var bad = report.checks.filter(function (c) { return c.state === 'bad'; }).length;
    var warn = report.checks.filter(function (c) { return c.state === 'warn'; }).length;
    if (!health) {
      verdictEl.innerHTML = '<strong style="color:#ff9b95">El host no está sirviendo el addon.</strong> ' +
        'Eso es exactamente lo que produce "Host Error" y por lo que Stremio no muestra enlaces. ' +
        'Levántalo (redeploy) y vuelve a probar.';
    } else if (bad) {
      verdictEl.innerHTML = '<strong style="color:#ff9b95">Hay ' + bad + ' comprobación(es) en fallo.</strong> ' +
        'El host está vivo; el problema está en el manifiesto o en la respuesta de streams.';
    } else if (warn) {
      verdictEl.innerHTML = '<strong style="color:#f0c674">El addon responde, con avisos.</strong> ' +
        'Si en Stremio sigues sin ver enlaces, ábrelo de nuevo: la primera petición de cada título ' +
        'tarda y la segunda ya sale de caché.';
    } else {
      verdictEl.innerHTML = '<strong style="color:#7ee787">Todo correcto.</strong> ' +
        'El addon responde y devuelve enlaces: si Stremio no los muestra, reinstálalo con la URL ' +
        'del manifiesto y asegúrate de que el addon está por encima de otros en la lista.';
    }
  }

  document.getElementById('again').addEventListener('click', run);
  document.getElementById('copy').addEventListener('click', function () {
    var txt = JSON.stringify(report, null, 2);
    if (navigator.clipboard) navigator.clipboard.writeText(txt);
    document.getElementById('extra').textContent = txt;
  });
  document.getElementById('probe').addEventListener('click', function () {
    var id = document.getElementById('id').value.trim();
    var extra = document.getElementById('extra');
    if (!id) { extra.textContent = 'Escribe un ID'; return; }
    extra.textContent = 'Consultando ' + id + ' …';
    var type = id.indexOf(':') >= 0 ? 'series' : 'movie';
    fetchJson('/stream/' + type + '/' + encodeURIComponent(id) + '.json', PROBE_MS).then(function (r) {
      var j = parse(r);
      var list = (j && j.streams) || [];
      var lines = [
        'HTTP ' + r.status + ' · ' + r.ms + ' ms · ' + list.length + ' enlaces',
      ];
      list.slice(0, 10).forEach(function (s, i) {
        lines.push((i + 1) + '. ' + (s.name || '') + ' · ' + (s.title || '').slice(0, 90));
        lines.push('   ' + String(s.url || s.externalUrl || '').slice(0, 120));
      });
      if (!list.length) lines.push('', 'Sin enlaces. Prueba /debug/' + id + ' para ver el paso exacto.');
      extra.textContent = lines.join('\\n');
      report.extra = { id: id, status: r.status, ms: r.ms, streams: list.length };
    });
  });
  run();
})();
</script>
</body>
</html>`;
}

module.exports = { page, STREAM_PROBE_MS };
