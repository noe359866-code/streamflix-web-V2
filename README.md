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
  con **las 27 fuentes activas**. La interfaz pública no muestra nombres de
  proveedores: solo una lista neutra ordenada por calidad (HLS, archivos
  directos, EMBED y EXTERNO).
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
- Los **archivos directos** (MP4, MKV, WebM, AVI, MOV…) se reproducen con
  `<video>` (sin `hls.js`) y llevan la insignia con su extensión en el selector.
  Son enlaces `url` normales, compatibles con Stremio; el addon los entrega sin
  proxy.
- Las fuentes **EXTERNO** no son `.m3u8`: se abren en una pestaña nueva
  porque son una web completa con muro de registro, no un reproductor
  embebible. Es el respaldo de la ficha.
- Las fuentes del addon marcadas **EMBED** no son `.m3u8`:
  al elegirlas se inserta un iframe visible dentro del reproductor, sin
  `sandbox` ni `referrerpolicy` restrictivo, tal como exige la documentación
  del proveedor. No se crea ni se precarga el iframe antes del clic, y al
  cerrar el reproductor se elimina.
- Errores de red/media de HLS y del elemento `<video>` se notifican con un toast
  para que el usuario pruebe otro enlace de la lista.

### Probar sin base de datos

Añade `?demo=1` a la URL (por ejemplo `/streamflex_v2.html?demo=1`) para cargar
un catálogo de ejemplo con películas con varios enlaces, una serie con dos
temporadas y un título sin enlaces. No se hacen llamadas a Supabase ni a
Cinemeta en ese modo; los streams de Hydra se simulan para mostrar la interfaz
(incluye fuentes MP4, EMBED y EXTERNO).
Usa `?demo=1&addon=off` para ver solo los enlaces locales.

> Si el problema es que **Stremio** no lista streams, revisa
> `stremio-kdramahls/README.md` (manifiesto viejo en caché, `/debug/<imdb_id>`
> y `/health`).

---

## Hydra (v3.8.0)

El addon se llama **Hydra** (`com.streamflix.hydra`) y mantiene **las 24
fuentes activas por defecto**, sin exclusiones experimentales ni filtros
implícitos. El tope de streams subió a **24** para que cada fuente tenga hueco.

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
npm --prefix stremio-kdramahls test        # 325 tests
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
plan B y caché de 24 h. Después entra al pipeline normal con las 27 fuentes.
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
Cinemeta + 27 fuentes) y el borde de BeamUp respondía `504` antes de devolver
la lista; Stremio lo interpreta como "sin streams". Se redujo el presupuesto
por defecto a **16 s** (`STREAM_BUDGET_MS`), los timeouts de búsqueda/info/directos
a 7/7/9 s y la consulta de metadatos externos se hace **en paralelo** con un
único timeout de 5 s. El resultado se cachea 10 min, así que la segunda
apertura es inmediata.

---

## v3.8.0: tres proveedores nuevos y todos los formatos directos

Se añaden como fuentes activas (27 en total, 27 enlaces como máximo):

| Clave | Sitio | Cómo entrega los streams |
|---|---|---|
| `mdh` | **MundoDonghua** | `/busquedas/<título>` → `/donghua/<slug>` → `/ver/<slug>/<N>`. El reproductor esconde los servidores en bloques JS empaquetados (Dean Edwards); se desempacan y sus iframes se resuelven. También se consulta `/api_donghua.php?slug=…` cuando aparece. |
| `ppd` | **Pelispedia** | `/?s=<título>` → `/pelicula/<slug>/` o `/serie/<slug>/` → iframes `?trembed=…&trid=…`, que se descargan para extraer HLS/archivos. |
| `d23` | **AnimeD23** | `/?s=<título>` → `/anime/<slug>/` → `/capitulo/<slug>-ep-<N>/` → `container.php?id=…`, que publica MP4 directos en `data-player-url` y enlaces de descarga. |

Y se cumple **«todo lo que sea compatible con Stremio»**: `isPlayableResult()`
ya no limita los MP4 a una sola fuente. Cualquier fuente puede devolver HLS
(`.m3u8`) o un archivo de vídeo directo (`.mp4`, `.m4v`, `.mkv`, `.webm`,
`.avi`, `.mov`, `.mpg`, `.wmv`, `.flv`, `.3gp`, `.ogv`, `.m2ts`) y el addon lo
emite como `url` con `notWebReady: false`, sin `proxyHeaders` y con la extensión
real en `filename` y en la etiqueta. Los HLS siguen llevando el `Referer` del
origen. Las páginas que no son un archivo siguen yendo como `externalUrl`.

Variables nuevas: `MUNDODONGHUA_BASE`, `PELISPEDIA_BASE`, `ANIMED23_BASE`,
`ANIMED23_PLAYER_BASE`. Sonda: `npm --prefix stremio-kdramahls run probe:new-sources`.

Validado contra los sitios reales desde CI (`probe:new-sources`, 2026-11-02):
MundoDonghua entregó **1 HLS** (Renegade Immortal E164), Pelispedia **1 HLS**
(Parasite) y AnimeD23 **3 MP4 directos** (Dragon Ball Super: Beerus E4). Los
episodios antiguos de MundoDonghua que solo publican un id de Dailymotion no
generan `url` reproducible y se omiten.
