# K-Drama HLS · Addon Stremio

Addon de Stremio con **K-Dramas en español** (subtitulado y latino) desde:

- **DoramasYT** — https://www.doramasyt.com
- **DoramasFlix** — https://doramasflix.co (con respaldo `.in`)
- **AsiaLiveAction** — https://asialiveaction.com

> **HLS-only:** el addon **solo entrega streams en formato HLS (`.m3u8`)**.
> Cualquier servidor que solo ofrezca MP4/MKV se descarta automáticamente.

## Catálogos

| Catálogo | Contenido |
|---|---|
| **K-Dramas** | Listado coreano de DoramasYT (`/genero/k-drama`), paginado |
| **En emisión** | Doramas en emisión de DoramasYT |
| **Buscar K-Dramas** | Búsqueda combinada en las 3 fuentes |

Cada ficha trae póster, fondo, sinopsis, año, géneros y lista de episodios.
Los streams se etiquetan con **servidor · calidad · audio · fuente**
(ej. `Filemoon · 720p / Sub Español · DoramasYT`) e incluyen subtítulos
cuando el servidor los expone.

## Instalación en Stremio

1. Despliega el addon (ver abajo) y copia la URL del manifiesto:
   `https://TU-SERVIDOR/manifest.json`
2. En Stremio ve a **Addons > Pegar URL del addon** (icono de pegar arriba a la derecha).
3. Pega la URL e instala. Aparecerán los catálogos **K-Dramas**, **En emisión** y **Buscar K-Dramas**.

También puedes abrir la URL del servidor en el navegador: verás la página
del addon con el botón **Instalar**.

> **Nota:** los streams usan cabeceras `Referer`/`Origin` (vía `proxyHeaders`,
> con `notWebReady: true`). Funcionan en las apps de Stremio de escritorio,
> Android/Android TV y iOS. Stremio Web no puede enviar cabeceras personalizadas,
> así que algunos streams no reproducirán ahí.

## Despliegue

### BeamUp (recomendado · hosting oficial de Stremio)

BeamUp es el PaaS oficial de Stremio para addons: despliegas con `git push`
y obtienes una URL pública `https://<id>-kdrama-hls.baby-beamup.club`.

**Requisitos:** Node.js, cuenta de GitHub y tu clave SSH añadida en GitHub.

```bash
npm install beamup-cli -g
beamup config        # host: a.baby-beamup.club · usuario: tu-usuario-github
cd streamflix-web-V2 # RAÍZ del repo (importante: BeamUp compila desde la raíz)
beamup init kdrama-hls
beamup               # despliega; imprime la URL pública
```

- Actualizar: `beamup deploy` (o `git push beamup HEAD:master --force`).
- Logs: `beamup logs` · Variables: `beamup secrets VERIFY_HLS 0` · Borrar: `beamup delete`.
- Manifiesto para Stremio: `https://<id>-kdrama-hls.baby-beamup.club/manifest.json`.

**Cómo está preparado:** la raíz del repo lleva un `package.json` + `Procfile`
mínimos que instalan (`heroku-postbuild`) y arrancan el addon de
`stremio-kdramahls/` con el buildpack Node de Heroku. No hay `Dockerfile` en
la raíz a propósito (el de `stremio-kdramahls/` es solo para Docker/VPS).
`beamup.json` es estado local del CLI: no se commitea.

**Deploy automático (CI):** el workflow `.github/workflows/deploy-beamup.yml`
despliega al hacer push a `main` (tras pasar los 48 tests). Configura estos
Secrets en GitHub → Settings → Secrets → Actions: `SSH_PRIVATE_KEY` (clave
dedicada, con su pública en tu GitHub), `BEAMUP_HOST` (`a.baby-beamup.club`),
`USERNAME_GITHUB`, `PROJECT_NAME` (`kdrama-hls`).

### Render (gratis)

1. Sube este repo a GitHub.
2. En [Render](https://render.com) crea un **Web Service** desde el repo:
   - **Root Directory:** `stremio-kdramahls`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - O usa el `render.yaml` incluido (Blueprint).
3. Copia la URL `https://TU-APP.onrender.com/manifest.json` a Stremio.

### VPS / Docker

```bash
cd stremio-kdramahls
docker build -t kdrama-hls .
docker run -d -p 7000:7000 --restart unless-stopped kdrama-hls
# Manifiesto: http://TU-IP:7000/manifest.json
```

### Local

```bash
cd stremio-kdramahls
npm install
npm start   # http://127.0.0.1:7000/manifest.json
```

## Desarrollo

```bash
npm test    # 48 tests unitarios (parsers, resolvers, manifiesto)
```

Estructura:

```
stremio-kdramahls/
├── addon.js            # manifiesto + handlers catalog/meta/stream
├── server.js           # servidor HTTP
├── lib/
│   ├── doramasyt.js      # catálogo K-Drama, caplist, players, /reproductor
│   ├── doramasflix.js    # búsqueda GraphQL, Next.js, __NEXT_DATA__
│   ├── asialiveaction.js # búsqueda WP, allVideos, embeds multinivel
│   ├── resolvers.js      # Filemoon, Vidhide, StreamWish, Lulu, Byse, genérico
│   ├── http.js           # fetch con cookies, redirects manuales, límites
│   ├── cache.js          # caché TTL en memoria
│   └── util.js           # URLs, filtro HLS, packer, concurrencia
└── test/               # tests (node:test, sin red)
```

Variables de entorno:

| Variable | Defecto | Uso |
|---|---|---|
| `PORT` | `7000` | Puerto HTTP |
| `DFX_BASES` | `doramasflix.co,.in` | Bases de DoramasFlix separadas por coma |
| `DFX_API` | `doramasflix-api…workers.dev` | API GraphQL de búsqueda |

## Cómo funciona (resumen técnico)

- **DoramasYT:** ficha `/dorama/<slug>` → episodios por POST caplist
  (con jar de cookies para el token CSRF) → players `data-player` →
  `/reproductor?video=` → embed → resolver HLS.
- **DoramasFlix:** búsqueda por GraphQL (`searchAll`) → ficha `/doramas/<slug>`
  (temporadas/episodios desde `__NEXT_DATA__`) → `/episodios/<slug>-SxE`
  (iframes + `server.json.link`) → resolver HLS.
- **AsiaLiveAction:** búsqueda `/?s=` (solo `/tv/`) → ficha con enlaces
  `/e/<n>/<id>t<s>/<código>/` (el nº sale del texto "Episodio N") →
  `allVideos` + iframes hasta 2 niveles, incluyendo Byse (AES-256-GCM)
  → solo `.m3u8`.
- **Filtro HLS:** verificación en cada resolver **y** en el handler de streams.
  Hosts solo-MP4 (MixDrop, StreamTape, Dood, OK.ru, etc.) se saltan sin descargar.

## Alcance y honestidad

- Los catálogos **K-Dramas** y **En emisión** son contenido coreano de DoramasYT.
- La **búsqueda** consulta las 3 fuentes: DoramasFlix filtra resultados claramente
  no coreanos cuando el país es legible (si no se puede saber, se muestra).
  AsiaLiveAction solo indexa series (`/tv/`).
- Los sitios cambian su HTML con frecuencia: si algo deja de resolver, revisa
  los logs (`[DoramasYT]`, `[DoramasFlix]`, `[AsiaLiveAction]`, …) y ajusta
  los selectores regex del scraper correspondiente.

## Aviso legal

Proyecto educativo y de uso personal. No aloja, copia ni distribuye ningún
contenido audiovisual: solo resuelve enlaces HLS públicos ya disponibles en
las webs de origen. Úsalo bajo tu responsabilidad y respeta los derechos de
los creadores apoyando las plataformas oficiales.

## Licencia

MIT
