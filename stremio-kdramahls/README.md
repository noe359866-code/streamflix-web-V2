# K-Drama HLS · Addon Stremio (solo streams)

Addon de Stremio que **solo devuelve streams**. No añade catálogos ni fichas:
no vas a ver listas nuevas ni búsquedas dentro del addon.

> **Cómo funciona:** abres cualquier serie en Stremio → el addon recibe
> el ID de IMDb (`tt1234567` o `tt1234567:1:3`) → resuelve el título real
> (incluido el título en español) → lo busca en **DoramasYT**, **DoramasFlix** y
> **AsiaLiveAction** → devuelve únicamente enlaces **HLS (`.m3u8`)** del episodio
> que estás viendo. Cualquier MP4/MKV se descarta.

## Qué hace exactamente

1. **Resolvedor de IMDb** (`lib/imdb.js`)
   - Cinemeta (Stremio): título internacional, año, TMDB id y lista de episodios.
   - IMDb suggestion: título + año.
   - Ficha de IMDb: `og:title`, JSON-LD, `alternateName`.
   - TMDB (`?language=es-MX` + `/{tv|movie}/{id}/titles`) y “also known as” de
     IMDb: títulos alternativos, priorizando los de España/Latinoamérica, que es
     como indexan los sitios de doramas.
2. **Búsqueda por título** en las 3 webs, probando primero el título en español
   y después el original/inglés.
3. **Emparejamiento** (`lib/match.js`) por similitud de título (ignora artículos
   y preposiciones), año, posición del buscador y **temporada**:
   los sitios suelen partir cada temporada en una ficha distinta
   (“Squid Game season 3”, “El Juego del Calamar 2 Latino”), así que se prioriza
   la ficha de la temporada pedida y se penalizan las demás.
4. **Mapeo de episodio**: traduce `T2E3` de IMDb al episodio real de la ficha
   (incluye el caso de sitios que juntan todas las temporadas en “Temporada 1”,
   usando el nº absoluto de episodio y sin contar los especiales de la T0).
5. **Resolución de embeds** (Filemoon, Vidhide, StreamWish, Lulu, Byse, Voe…)
   y **doble filtro HLS**: en cada resolver y otra vez en el handler de streams.

## Sin catálogo (a propósito)

| Antes (v1) | Ahora (v2) |
|---|---|
| `resources: [catalog, meta, stream]` | `resources: [stream]` |
| `types: [series]` + catálogos | `types: [series]` (sin catálogos) |
| `idPrefixes: [kd:]` | `idPrefixes: [tt]` |
| Catálogos “K-Dramas”, “En emisión”, “Buscar” | `catalogs: []` |
| Había que buscar dentro del addon | Abres el título en Stremio y el addon entrega los streams |

El addon aparece como **proveedor de streams** para cualquier **serie** de IMDb.
Si el título no existe en las webs, devuelve una lista vacía.

## Instalación en Stremio

1. Despliega el addon (ver abajo) y copia la URL del manifiesto:
   `https://TU-SERVIDOR/manifest.json`
2. En Stremio: **Addons → Pegar URL del addon** (icono de pegar arriba a la derecha).
3. Abre una serie y elige un stream de **K-Drama HLS**.

Los streams se etiquetan con **servidor · calidad**, y debajo
**audio · fuente · episodio**, por ejemplo:

```
Filemoon · 720p
Sub Español · DoramasYT · E3
```

> **Nota:** los streams usan cabeceras `Referer`/`Origin` (vía `proxyHeaders`,
> con `notWebReady: true`). Funcionan en las apps de Stremio de escritorio,
> Android/Android TV y iOS. Stremio Web no puede enviar cabeceras personalizadas,
> así que algunos streams no reproducirán ahí.

### Actualizar el addon en Stremio

El servidor envía `Cache-Control: no-store` + `X-Accel-Expires: 0` en
`/manifest.json`, `/stream/...` y `/health` para que nginx/Cloudflare de BeamUp
no dejen el manifest viejo cacheado (si se cachea, Stremio sigue anunciando la
versión anterior —p. ej. la v1.1.0 con catálogos y prefijo `kd:`— y **no pide
streams** para los IDs `tt…`).

Si aún así sigue apareciendo la versión antigua:

1. `Addons → K-Drama HLS → Actualizar` (o desinstalar y volver a instalar).
2. Como último recurso, instala el manifest con un parámetro para saltar la
   caché: `.../manifest.json?v=230`. Stremio ignora la query al guardar el
   addon; solo sirve para esquivar la caché del borde.

## Diagnóstico (`/debug`)

Si algo no devuelve streams, abre en el navegador:

| URL | Qué muestra |
|---|---|
| `/debug/tt13433812:1:3` | Serie (Vincenzo, T1E3): título resuelto, consultas, resultados de cada web y streams encontrados |
| `/debug/tt6751668?type=movie` | Probar una película (solo diagnóstico; el addon se anuncia para series) |
| `/debug/tt13433812:1:3?fresh=1` | Igual pero ignorando la caché |
| `/debug/tt13433812:1:3?type=series&budget=60000` | Forzar tipo y presupuesto |
| `/health` | Estado del servicio |

Ejemplo de respuesta (resumida):

```json
{
  "ok": true,
  "info": { "name": "Vincenzo", "names": ["Vincenzo", "Binsenjo"], "year": 2021 },
  "queries": ["Binsenjo", "Vincenzo"],
  "search": [
    { "source": "dyt", "query": "Vincenzo", "found": 1,
      "picked": [{ "title": "Vincenzo", "score": 1 }] }
  ],
  "sources": [{ "source": "dyt", "label": "DoramasYT", "count": 2 }],
  "streams": [{ "server": "Filemoon", "quality": "720p", "source": "DoramasYT", "episode": 1 }]
}
```

Cada entrada de `sources` lleva una traza `diag` con el recorrido por ficha y
candidato: `meta` (episodios detectados), `episode` (mapeo T/E), `detail`
(players encontrados, embeds abiertos) y, en `/debug`, `resolve.embeds` con la
URL de cada embed, su host, el estado HTTP, el tamaño de la respuesta y si esa
página contenía un `.m3u8`. Así se distingue un embed muerto (404), uno
bloqueado (200 con 1–2 KB, típico de un desafío de Cloudflare) o uno que
sencillamente no es HLS (MP4).

Los logs del servidor (`[pipeline]`, `[DoramasYT]`, `[DoramasFlix]`,
`[AsiaLiveAction]`, `[IMDb]`) muestran el mismo recorrido.

## Estado de las fuentes (notas)

- **DoramasFlix** funciona: la ficha enlaza `/capitulos/<slug>-<S>x<E>` (el
  antiguo `/episodios/…` da 404) y los embeds pasan por `embedshortener.co`,
  que lleva la URL real en un JWT base64. Se desenvuelve y se resuelve el host
  final (normalmente **ok.ru**, que sí entrega `.m3u8`).
- **DoramasYT** abre los episodios y los players, pero desde la IP del hosting
  filemoon/luluvdo/playerwish devuelven páginas de ~1–2 KB (desafío de
  Cloudflare) y Listeamed responde 429/401: no hay HLS que extraer.
- **AsiaLiveAction** bloquea con 403 la búsqueda desde IPs de datacenter.
- Los `.m3u8` de ok.ru llevan `srcIp=<ip del servidor>`: si la reproducción
  falla en tu red, es por eso (no es un fallo del addon).

Usa `/debug/<id>` para ver el detalle de cada embed si algo deja de funcionar.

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
despliega al hacer push a `main` (tras pasar los tests). Configura estos
Secrets en GitHub → Settings → Secrets → Actions: `SSH_PRIVATE_KEY` (clave
dedicada, con su pública en tu GitHub), `BEAMUP_HOST` (`a.baby-beamup.club`),
`USERNAME_GITHUB`, `PROJECT_NAME` (`kdrama-hls`).

El job **no se fía del código de salida del push**: BeamUp tiene un fallo en su
hook `beamup-sync-swarm` que, al terminar el despliegue, revienta con
`SyntaxError: Unexpected end of JSON input` y responde
`! [remote rejected] HEAD -> master (pre-receive hook declined)` aunque el build
y el arranque del contenedor hayan ido bien. Por eso, después del push el
workflow consulta `https://<hash>-<proyecto>.baby-beamup.club/health?v=<sha>` y:

- da el despliegue por bueno si `version` es la de `package.json` y `rev`
  (que expone `/health` desde `GIT_REV`) empieza por el commit desplegado;
- si el push fue rechazado pero la versión nueva ya está publicada, el job sale
  **en verde** con un *warning* explicando que el fallo es de BeamUp;
- solo falla si el addon **no** quedó actualizado (y entonces publica el log del
  push como anotaciones del job, que sí se pueden leer desde la API).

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
npm test    # 95 tests unitarios (parsers, IMDb, emparejamiento, pipeline, HLS)
```

Estructura:

```
stremio-kdramahls/
├── addon.js            # manifiesto (solo stream) + handler de streams
├── server.js           # HTTP: addon, /debug, /health y página de instalación
├── lib/
│   ├── imdb.js           # ID de IMDb -> títulos (Cinemeta, IMDb, TMDB)
│   ├── match.js          # similitud de títulos + mapeo de temporada/episodio
│   ├── pipeline.js       # IMDb -> búsqueda -> ficha -> embeds -> HLS
│   ├── doramasyt.js      # ficha, caplist, players, /reproductor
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
| `STREAM_BUDGET_MS` | `40000` | Presupuesto máximo por petición de streams |
| `DFX_BASES` | `doramasflix.co,.in` | Bases de DoramasFlix separadas por coma |
| `DFX_API` | `doramasflix-api…workers.dev` | API GraphQL de búsqueda |

## Cómo funciona (resumen técnico)

- **IMDb:** Cinemeta + suggestion en paralelo; si fallan, la ficha de IMDb.
  Después se añaden títulos alternativos desde TMDB (página localizada y
  `/titles`) y del “also known as” de IMDb, priorizando España/Latinoamérica.
  Todo cacheado 2 h. Esos alias en español se prueban primero en los buscadores.
- **DoramasYT:** búsqueda `/buscar?q=` (funciona tanto con el título español
  como con el inglés) → ficha `/dorama/<slug>` → episodios por POST caplist
  (con jar de cookies para el token CSRF) → players `data-player`
  → `/reproductor?video=` → embed → resolver HLS.
- **DoramasFlix:** búsqueda por GraphQL (`searchAll`); si la API responde vacía
  o falla se usa el buscador del sitio (`/buscar?q=`) → ficha `/doramas/<slug>`
  (temporadas/episodios desde `__NEXT_DATA__`) → `/episodios/<slug>-SxE`
  (iframes + `server.json.link`) → resolver HLS.
- **AsiaLiveAction:** búsqueda `/?s=` (solo `/tv/`) → ficha con enlaces
  `/e/<n>/<id>t<s>/<código>/` (el nº sale del texto “Episodio N”) →
  `allVideos` + iframes hasta 2 niveles, incluyendo Byse (AES-256-GCM)
  → solo `.m3u8`.
- **Filtro HLS:** verificación en cada resolver **y** en el handler de streams.
  Hosts solo-MP4 (MixDrop, StreamTape, Dood, OK.ru, etc.) se saltan sin descargar.
- **Caché:** títulos IMDb 2 h · búsquedas 10 min · fichas 30 min ·
  resultados con streams 10 min.
- **Tiempos:** título ~1-4 s (Cinemeta + TMDB); búsquedas en paralelo; la
  petición se corta a los `STREAM_BUDGET_MS` (40 s por defecto).

## Alcance y honestidad

- El addon solo responde por IDs de IMDb y se anuncia **solo para series**
  (las webs de doramas indexan series). No crea catálogos ni fichas.
- El pipeline mantiene soporte de películas para diagnóstico (`?type=movie`),
  pero no se anuncia en el manifiesto.
- Los catálogos de las webs son de dramas asiáticos (K-dramas, C-dramas,
  J-dramas, lakorns). Si el título de IMDb no está en ninguna de las tres webs,
  no hay streams.
- DoramasFlix filtra resultados claramente no coreanos cuando el país es
  legible (si no se puede saber, se muestra). AsiaLiveAction solo indexa series.
- Los sitios cambian su HTML con frecuencia: si algo deja de resolver, revisa
  `/debug/…` y los logs y ajusta los selectores regex del scraper correspondiente.

## Aviso legal

Proyecto educativo y de uso personal. No aloja, copia ni distribuye ningún
contenido audiovisual: solo resuelve enlaces HLS públicos ya disponibles en
las webs de origen. Úsalo bajo tu responsabilidad y respeta los derechos de
los creadores apoyando las plataformas oficiales.

## Licencia

MIT
