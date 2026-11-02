'use strict';

/**
 * Página pública `/extractor`: pega una URL de ficha/capítulo/reproductor y
 * lista los HLS y MP4 que devuelve `/extract`.
 *
 * Marca neutra: no se nombran las fuentes. Todo se ejecuta en el navegador
 * contra este mismo origen; el servidor es quien abre las páginas de origen.
 */

function page({ version = '', base = '' } = {}) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Extractor HLS / MP4 · Hydra</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
         background: radial-gradient(circle at 20% 0%, #1d2440, #0a0c14 60%); color: #e8ecf5;
         min-height: 100vh; padding: 36px 18px; }
  main { max-width: 900px; margin: 0 auto; }
  h1 { font-size: 26px; margin: 0 0 4px; letter-spacing: -.02em; }
  .sub { color: #8792a8; font-size: 14px; margin: 0 0 20px; }
  .card { background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.1);
          border-radius: 16px; padding: 20px; margin-bottom: 16px; }
  label { display: block; font-size: 12px; font-weight: 700; letter-spacing: .04em;
          text-transform: uppercase; color: #9aa6bd; margin: 0 0 6px; }
  input, select { background: #0c1220; border: 1px solid rgba(255,255,255,.15); color: #e8ecf5;
                  border-radius: 10px; padding: 11px 12px; font: inherit; font-size: 14px; }
  input[type=url] { width: 100%; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: end; margin-top: 12px; }
  .row > div { flex: 1 1 130px; }
  .row input, .row select { width: 100%; }
  .check { display: flex; align-items: center; gap: 8px; color: #b9c3d6; font-size: 13px;
           text-transform: none; letter-spacing: 0; font-weight: 500; margin: 0; }
  button, a.btn { display: inline-block; padding: 11px 18px; border-radius: 10px; border: 0;
                  background: #3b82f6; color: #fff; font-weight: 700; cursor: pointer;
                  text-decoration: none; font-size: 14px; }
  button.ghost, a.ghost { background: rgba(255,255,255,.1); color: #cbd5e1; }
  button:disabled { opacity: .55; cursor: wait; }
  .status { color: #9fd0ff; font-size: 13px; margin-top: 12px; min-height: 18px; }
  .err { color: #ff9b95; }
  .counts { display: flex; gap: 10px; flex-wrap: wrap; margin: 14px 0 8px; }
  .badge { font-size: 12px; font-weight: 800; padding: 5px 11px; border-radius: 999px;
           background: rgba(88,166,255,.14); border: 1px solid rgba(88,166,255,.35); }
  .badge.mp4 { background: rgba(255,107,107,.14); border-color: rgba(255,107,107,.45); color: #ffc0c0; }
  .item { border-top: 1px solid rgba(255,255,255,.08); padding: 12px 0; }
  .item:first-of-type { border-top: 0; }
  .meta { font-size: 12px; color: #8792a8; margin-bottom: 4px; }
  code { display: block; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
         font-size: 12.5px; color: #8fd0ff; word-break: break-all; }
  .actions { margin-top: 8px; display: flex; gap: 8px; flex-wrap: wrap; }
  .actions button { padding: 6px 12px; font-size: 12px; }
  pre { background: #0b1120; border: 1px solid rgba(255,255,255,.1); border-radius: 10px;
        padding: 12px; overflow: auto; max-height: 240px; color: #b9c7de; font-size: 12px; }
  .muted { color: #7f8aa3; font-size: 12.5px; line-height: 1.6; }
</style>
</head>
<body>
<main>
  <h1>Extractor HLS / MP4</h1>
  <p class="sub">Hydra v${version} · ${base}</p>

  <div class="card">
    <label for="url">URL de la ficha, capítulo o reproductor</label>
    <input id="url" type="url" placeholder="https://…/capitulo/… o https://…/e/movie?…" autocomplete="off" spellcheck="false">
    <div class="row">
      <div><label for="season">Temporada</label><input id="season" type="number" min="1" value="1"></div>
      <div><label for="episode">Episodio</label><input id="episode" type="number" min="1" value="1"></div>
      <div><label for="format">Formato</label>
        <select id="format">
          <option value="all">HLS + MP4</option>
          <option value="hls">Solo HLS</option>
          <option value="mp4">Solo MP4</option>
        </select>
      </div>
      <div><label>&nbsp;</label><label class="check"><input id="movie" type="checkbox"> Es película</label></div>
      <div><label>&nbsp;</label><label class="check"><input id="deep" type="checkbox" checked> Extracción profunda</label></div>
    </div>
    <div class="row" style="margin-top:16px">
      <button id="run">Extraer enlaces</button>
      <a class="btn ghost" href="/">Volver</a>
      <a class="btn ghost" href="/health">/health</a>
    </div>
    <div id="status" class="status"></div>
  </div>

  <div class="card" id="results" style="display:none">
    <div id="counts" class="counts"></div>
    <div id="list"></div>
    <p class="muted">Los HLS pueden necesitar cabeceras <code>Referer</code> en el
       reproductor de escritorio/Android; los MP4 se abren directamente. Si un
       enlace falla, prueba el siguiente de la lista.</p>
    <pre id="raw" style="display:none"></pre>
  </div>

  <p class="muted">También sirven las URL de reproductores embebidos: se abren
     con cabeceras de iframe y se recorren sin ejecutar JavaScript. Desde
     terminal: <code>npm run extract -- "https://…/capitulo/…"</code> o con
     <code>--format mp4 --json</code>. La API es <code>/extract?url=…</code>.</p>
</main>
<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
function badge(n, label, cls) {
  return '<span class="badge ' + (cls || '') + '">' + esc(label) + ': ' + n + '</span>';
}
function copy(text, btn) {
  navigator.clipboard.writeText(text).then(() => {
    const old = btn.textContent; btn.textContent = 'Copiado';
    setTimeout(() => { btn.textContent = old; }, 1200);
  }).catch(() => { btn.textContent = 'Copia manual'; });
}
function render(data) {
  $('results').style.display = 'block';
  $('counts').innerHTML = badge(data.hls.length, 'HLS') + badge(data.mp4.length, 'MP4', 'mp4')
    + badge((data.diag && data.diag.pages) || 0, 'Páginas');
  const rows = (data.streams || []).map((s) => {
    const meta = [s.format === 'hls' ? 'HLS' : (s.ext || 'MP4').toUpperCase(),
                  s.quality || 'Auto', s.audio || ''].filter(Boolean).join(' · ');
    return '<div class="item"><div class="meta">' + esc(meta) + '</div>'
      + '<code>' + esc(s.url) + '</code><div class="actions">'
      + '<button data-url="' + esc(s.url) + '">Copiar URL</button>'
      + '<a class="btn ghost" target="_blank" rel="noopener" href="' + esc(s.url) + '">Abrir</a>'
      + '</div></div>';
  }).join('');
  $('list').innerHTML = rows || '<p class="muted">No se encontraron enlaces reproducibles.</p>';
  for (const btn of $('list').querySelectorAll('button[data-url]')) {
    btn.addEventListener('click', () => copy(btn.dataset.url, btn));
  }
  $('raw').textContent = JSON.stringify(data, null, 2);
}
$('run').addEventListener('click', async () => {
  const url = $('url').value.trim();
  const status = $('status');
  if (!url) { status.className = 'status err'; status.textContent = 'Pega una URL primero.'; return; }
  const q = new URLSearchParams({
    url, season: $('season').value, episode: $('episode').value,
    format: $('format').value, deep: $('deep').checked ? '1' : '0',
  });
  if ($('movie').checked) q.set('movie', '1');
  status.className = 'status';
  status.textContent = 'Extrayendo… (puede tardar unos segundos)';
  $('run').disabled = true;
  try {
    const res = await fetch('/extract?' + q.toString(), { cache: 'no-store' });
    const data = await res.json();
    render(data);
    status.textContent = data.ok
      ? 'Listo: ' + (data.streams || []).length + ' enlace(s).'
      : (data.error || 'Sin enlaces');
    if (!data.ok) status.className = 'status err';
  } catch (e) {
    status.className = 'status err';
    status.textContent = 'No se pudo consultar el extractor: ' + e.message;
  } finally {
    $('run').disabled = false;
  }
});
$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('run').click(); });
</script>
</body>
</html>`;
}

module.exports = { page };
