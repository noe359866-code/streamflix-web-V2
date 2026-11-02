# StreamFlex Web V2 · addon **Hydra**

Interfaz web (`streamflex_v2.html`) + addon de Stremio de solo streams
(`stremio-kdramahls/`, ahora con la marca **Hydra**). La web lee su catálogo de Supabase **y consulta el addon
en vivo en BeamUp** para ofrecer enlaces reproducibles; el addon también sirve a
Stremio directamente.

## Selección y reproducción de videos

Antes, al abrir una ficha solo aparecía **Reproducir** si el registro del
catálogo tenía exactamente una columna `url`, y las series exigían un esquema
fijo (`seasons.show_id` → `episodes.season_id` → `episodes.url`). Si los enlaces
estaban en otra columna/tabla, o el tipo venía como `película` / `serie`, la
ficha se quedaba sin ninguna opción para elegir y reproducir videos.

Ahora, al abrir cualquier título se muestra siempre un panel **Videos
disponibles** con un botón por cada enlace (nombre del servidor/calidad, etiqueta
HLS, dominio). En series hay selector de temporadas y, al pulsar un episodio, se
despliegan sus enlaces. Si no hay enlaces, se explica el motivo y se puede pegar
un `.m3u8`/`.mp4` manualmente.

### De dónde se leen los enlaces

Los enlaces se buscan en dos sitios, y **todos** aparecen juntos en el selector:

- Columnas del registro: `url`, `video_url`, `stream_url`, `m3u8`, `url_hd`,
  `link`, `file`… (cualquier columna cuyo nombre sugiera un enlace).
- Arrays u objetos, también como texto JSON: `sources`, `links`, `videos`,
  `streams`, `temporadas`, `episodes`… con `name`/`server`/`quality` como etiqueta.
- Tablas relacionadas descubiertas automáticamente vía OpenAPI de PostgREST:
  `videos`, `video_sources`, `streams`, `sources`, `links`, `enlaces`, etc.,
  unidas por `content_id`, `show_id`, `episode_id`, `serie_id`…
- Temporadas/episodios con claves alternativas (`serie_id`, `temporada_id`,
  `season_number`, `episode_number`) o agrupados por número de temporada.

- **Addon Hydra en vivo (BeamUp):** `https://7e2a912be9c9-kdrama-hls.baby-beamup.club`
  con **las 27 fuentes activas** (26 en cada búsqueda: la que solo da embeds
  queda fuera). La interfaz pública no muestra nombres de proveedores: solo una
  lista neutra ordenada por calidad (HLS, MP4/MKV/WebM y EXTERNO).
  Para películas se pide `/stream/movie/<tt…>.json`; para series,
  `/stream/series/<tt…>:<T>:<E>.json` por cada episodio. Si el catálogo no trae
  `imdb_id`, se resuelve el título/año con Cinemeta (igual que Stremio). Los
  streams llegan **después** de pintar los enlaces locales, con una línea de
  estado, porque la búsqueda en las webs puede tardar hasta ~40 s.

Si no aparece nada, casi siempre es porque **no hay enlaces en la base**, porque
las políticas **RLS** no permiten leerlos, o porque el título no tiene un ID de
IMDb resoluble. El aviso del panel incluye el diagnóstico cuando Supabase
devuelve un error de permisos.

> Los streams del addon llevan `proxyHeaders` (`Referer`/`Origin`) y, en algunos
> servidores, van atados a la IP de BeamUp. En un navegador no se pueden enviar
> esas cabeceras: algunos enlaces reproducirán y otros no. Por eso se listan
> **todos** para probar alternativas y se conserva el campo de enlace manual.

Configuración del addon en la web:

| Parámetro | Efecto |
|---|---|
| (por defecto) | usa el BeamUp público indicado arriba |
| `?addon=https://otro-servidor` | cambia la URL y la guarda en `localStorage` |
| `?addon=off` | desactiva la consulta al addon (solo Supabase) |

### Reproductor

- `hls.js` se usa solo si está disponible; si el CDN falla, se intenta HLS nativo
  o enlace directo, y se muestra un aviso en vez de fallar en silencio.
- Los **MP4** directos se reproducen con `<video>` (sin `hls.js`) y llevan la
  insignia **MP4** en el selector. Son enlaces `url` normales, compatibles
  también con Stremio; el addon los entrega sin proxy.
- Las fuentes **EXTERNO** no son `.m3u8`: se abren en una pestaña nueva
  porque son una web completa con muro de registro, no un reproductor
  embebible. Es el respaldo de la ficha.
- Los **reproductores embebidos ya no se usan**: el addon no envía streams
  `EMBED` (un iframe de otra web) y la web descarta el `externalUrl` que no
  venga marcado como enlace externo. La lista solo tiene enlaces que el
  reproductor de Stremio abre de verdad: HLS y archivos directos. Para
  depurar, el addon puede volver a emitirlos con `HYDRA_EMBEDS=1`.
- Errores de red/media de HLS y del elemento `<video>` se notifican con un toast
  para que el usuario pruebe otro enlace de la lista.

### Probar sin base de datos

Añade `?demo=1` a la URL (por ejemplo `/streamflex_v2.html?demo=1`) para cargar
un catálogo de ejemplo con películas con varios enlaces, una serie con dos
temporadas y un título sin enlaces. No se hacen llamadas a Supabase ni a
Cinemeta en ese modo; los streams de Hydra se simulan para mostrar la interfaz
(incluye fuentes HLS, MP4 y EXTERNO).
Usa `?demo=1&addon=off` para ver solo los enlaces locales.

> Si el problema es que **Stremio** no lista streams, revisa
> `stremio-kdramahls/README.md` (manifiesto viejo en caché, `/debug/<imdb_id>`
> y `/health`).

---

## Hydra (v3.8.2)

> Esta versión absorbe también la PR #16 (misma idea de las tres fuentes, con
> implementación más corta y sin `/diagnostico`): se conserva la de esta rama,
> que trae los parsers con sus propios tests, la retirada de los embeds y el
> diagnóstico en vivo.

El addon se llama **Hydra** (`com.streamflix.hydra`) y mantiene **las 27
fuentes activas por defecto**, sin exclusiones experimentales ni filtros
implícitos. El tope de streams subió a **30** para que cada fuente tenga hueco.

En cada búsqueda participan **26**: FacilitoPlay solo produce embebidos y los
embebidos ya no se envían.

### Sin embebidos (v3.8.1)

**Nuevo en v3.8.2 · `https://<host>/diagnostico`**: una página para el navegador
que separa los dos problemas que se confunden siempre.

- **BeamUp muestra "Host Error"** → el contenedor no responde (suspendido por
  inactividad, desplegando o caído). No es el addon: mientras el host no
  conteste, Stremio tampoco puede pedir streams. Un ping externo a `/health`
  cada 5 min evita que la app gratuita se duerma.
- **El host responde pero Stremio no muestra enlaces** → la primera lista de un
  título tarda; Stremio descarta las lentas. Ahora el presupuesto de la primera
  respuesta es de **7 s** (`STREAM_BUDGET_MS`), se devuelve lo que haya y la
  lista se completa en segundo plano (45 s) para que la segunda apertura salga
  entera y al instante desde caché.

`/diagnostico` comprueba en vivo: `/health`, `/manifest.json`, una película y
una serie (con tiempos), y permite probar cualquier ID de IMDb.


La lista de streams ya **no incluye reproductores embebidos** (`EMBED`): era un
iframe de otra web que Stremio no puede abrir sin salir del reproductor y que
casi nunca funcionaba. Ahora:

- El pipeline descarta los resultados `kind: 'iframe'` (`isPlayableResult`) y no
  consulta las fuentes que solo dan embeds (`effectiveSources`), así que
  FacilitoPlay no gasta peticiones: `/health` muestra **27 fuentes, 26 activas**.
- La web ya no pinta la insignia `EMBED`, no abre iframes dentro del reproductor
  y, si un addon antiguo manda uno, lo ignora (`externalUrl` solo se acepta con
  `external: true`, es decir, la ficha externa → pestaña nueva).
- Se puede volver atrás para depurar con `HYDRA_EMBEDS=1`.

### Nuevas fuentes (v3.8.0)

| Fuente | Qué aporta | Cómo se resuelve |
|---|---|---|
| **Mundo Donghua** | donghua en español: series, películas, OVAs y especiales | buscador = catálogo completo filtrado en memoria; capítulos en `li.md-episode-item`; servidores en bloques **empaquetados** (packer) → StreamWish/VOE → `.m3u8` |
| **PelisPedia** (`pelispedia.is`) | películas y series en latino, castellano y VOSE | `/?s=`, `/pelicula/<slug>/` · `/serie/<slug>/`, capítulos `/capitulo/<slug>-temporada-<S>-capitulo-<E>/`; pestañas "OPCIÓN N" con iframes **trembed → fastream** (`.m3u8`) |
| **AnimeD23** | anime sub/lat/cast, películas y OVAs | `/?s=`, `/anime/<slug>/`, `/capitulo/<slug>-ep-<n>/` → contenedor `animed23.online/container.php` por idioma (**SUB/LAT/CAST**) → **Byse** (`.m3u8`) |

### Todo lo que Stremio reproduce

El pipeline ya no es "solo HLS". Ahora entrega **cualquier enlace compatible con
Stremio**:

- HLS (`.m3u8`) con `proxyHeaders` para el `Referer` del origen.
- **Archivos directos**: `.mp4`, `.m4v`, `.mkv`, `.webm`, `.mov`. Se entregan
  como `url` sin proxy (`notWebReady: false`) porque los abre el reproductor
  nativo. La marca `kind: 'video'` se pone automáticamente por extensión, así
  que **cualquier fuente** puede aportar un MP4 (antes solo FreePelis).
- Fichas externas (`externalUrl` → pestaña nueva).
- **Nada de embeds**: los reproductores embebidos (`EMBED`/iframe) están
  apagados por defecto (`HYDRA_EMBEDS=1` los reactiva solo para depurar), así
  que FacilitoPlay —la única fuente que solo produce iframes— no se consulta.
- Lo que **no** es vídeo (una web, un `.zip`, un enlace de descarga tipo MEGA o
  Gofile) se sigue descartando.

Regla de marca neutra: los nombres de los proveedores **no se muestran** en el
manifiesto, la landing, `/health`, la web ni en los títulos/descripciones de los
streams de Stremio. Siguen existiendo en el código, los logs y esta
documentación técnica; `/debug/<imdb>?reveal=1` (o `HYDRA_DEBUG_REVEAL=1`) los
muestra solo para depurar.

`ADDON_SOURCES` sigue disponible como filtro **explícito y opcional** para
probar una fuente suelta; si no se define, se usan todas. El logo y la URL de
instalación se sirven desde el propio addon (`/logo.png` y `/manifest.json`):
el repo es privado, así que un enlace a `raw.githubusercontent.com` daría 404.
`npm run check:live` verifica, sobre el addon publicado, el nombre/ID, el logo,
la ausencia de nombres de proveedores en manifiesto/landing/streams y el número
de fuentes activas.

```
npm --prefix stremio-kdramahls test        # 345 tests
npm --prefix stremio-kdramahls run check:live
```

---

## ¿Por qué Stremio no mostraba streams? (v3.7.1)

El servidor sí devuelve streams para IDs de IMDb (`tt…`), pero **Stremio
filtra los addons por `types` e `idPrefixes` antes de llamarlos**. Hydra solo
declaraba `types: [movie, series]` e `idPrefixes: [tt]`, así que:

- Los catálogos de **anime** (Kitsu, MyAnimeList, AniList, AniDB) usan
  `kitsu:…`, `mal:…`, `anilist:…` y `type: anime` → Stremio nunca llamaba al
  addon. Verificado: `/stream/series/kitsu:113538:1:1.json` devolvía
  `{"streams":[]}`.
- Los catálogos del addon de **TMDB/TVDB** usan `tmdb:…` / `tvdb:…` → mismo
  problema.

Ahora el manifiesto declara `types: [movie, series, anime]` y los siete
prefijos. `lib/stremioIds.js` traduce cada ID externo a su `tt…[:T:E]`
equivalente consultando el addon de metadatos correspondiente (Kitsu para
anime, TMDB para `tmdb:`/`tvdb:`), con búsqueda por título en Cinemeta como
plan B y caché de 24 h. Después entra al pipeline normal con las 24 fuentes.
`/resolve?id=kitsu:1:5&type=anime` permite ver la traducción en vivo.

Además: **las respuestas vacías ya no se cachean** en Stremio (`cacheMaxAge: 0`,
`staleError: 0`), para que un reinicio del contenedor durante un despliegue no
deje una lista vacía pegada.

> Si aun así no ves streams, el problema suele estar en la **instalación**:
> Stremio guarda la URL al instalar. Desinstala el addon y pega de nuevo
> `https://7e2a912be9c9-kdrama-hls.baby-beamup.club/manifest.json`
> (la landing muestra la correcta). En Stremio Web algunos HLS con cabeceras
> `Referer`/`Origin` no reproducen por limitaciones del navegador; usa la app
> de escritorio/Android o prueba un enlace MP4.

### Tercer ajuste: el timeout (v3.7.1)

Una petición **fría** con ID externo podía tardar más de 30 s (metadatos +
Cinemeta + 24 fuentes) y el borde de BeamUp respondía `504` antes de devolver
la lista; Stremio lo interpreta como "sin streams". Se redujo el presupuesto
por defecto a **7 s** (`STREAM_BUDGET_MS`), los timeouts de búsqueda/info/directos
a 7/7/9 s y la consulta de metadatos externos se hace **en paralelo** con un
único timeout de 5 s.

Ese presupuesto es el de la **primera** respuesta: si quedaron fuentes por
contestar, el pipeline devuelve lo que ya tiene, lo marca `truncated` y el
addon completa la lista en segundo plano (`STREAM_FULL_BUDGET_MS`, 45 s) para
que la siguiente apertura del mismo título salga completa y al instante desde
caché. Antes el presupuesto era de 16 s y Stremio, que descarta las listas
lentas, mostraba "sin enlaces" aunque `/debug` (45 s) sí los encontrara.
