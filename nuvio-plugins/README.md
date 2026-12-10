# Nuvio Latam Plugins

Plugins (providers) de **Nuvio** para trece webs en español. Cada provider corre
dentro de la app (QuickJS/Hermes), recibe el **TMDB ID** del título y devuelve
los HLS listos para el reproductor nativo, **con subtítulos en español
adjuntos** (OpenSubtitles v3, sin clave).

| Provider | Web | Contenido | Idiomas | Cadena |
|---|---|---|---|---|
| `flixlatam` | [flixlatam.com](https://flixlatam.com/) | Películas, series, anime, doramas | es | `/search?s=` → ficha → `/vidurl/` (AES-256-CBC) o embed externo → HLS |
| `moviemaster` | [demo.moviemaster.lat](https://demo.moviemaster.lat/) | Películas y series | LAT / ESP / SUB | `/search?q=` → `/movie` \| `/series` → `PM_UI` → `/servers` → `/video` → HLS |
| `pelisjuanita` | [pelisjuanita.org](https://pelisjuanita.org/) | Películas y series | es | `/api/rest/v1/search` → `content` → `episodes` → player `videoapp.mov` → Vimeos/VideoAPI |
| `videoapp` | [videoapp.mov](https://videoapp.mov/) | Películas y series | LAT | id de TMDB directo → `/e/movie/…` \| `/e/tv/…` → intersticial `#playback` → HLS (sin buscador ni sitio intermedio) |
| `cinehax` | [cinehax.com](https://cinehax.com/) | Películas y series | LAT / ESP / SUB | id de TMDB directo → ficha → embeds del HTML **o** player UnLimPlay por id (formato nuevo) → HLS |
| `sololatino` | [sololatino.net](https://sololatino.net/) | Películas y series | LAT / ESP / SUB | `/buscar?q=` → ficha → token de `server-btn` → `POST /api/player-url` (respaldo Embed69) |
| `cuevana` | [cuevanas3.pro](https://cuevanas3.pro/) | Películas, series y anime | LAT / ESP / SUB | `/wp-api/v1/search` → `player?postId=` → `player.php` → Vimeos/VideoApp/VOE/StreamWish |
| `latanime` | [latanime.org](https://latanime.org/) | Anime (películas y series) | LAT / ESP / SUB | `/buscar?q=` → `/anime/<slug>` → `/ver/…-episodio-n` → `data-player` (base64) → Filemoon/Dood/Lulu/MixDrop/VOE |
| `lamovie` | [lamovie.org](https://lamovie.org/) | Películas y series | LAT | slug directo → `/wp-api/v1/single` → `player?postId=` → Vimeos/VideoApp |
| `zonaleros` | [zona-leros.com](https://www.zona-leros.com/) | Películas, series y anime | LAT | `/search?q=` → ficha → `POST /api/calidades` (ROT13+Base64) → Vimeos/Netu → HLS; si no hay player, torrents y enlaces MEGA/1fichier |
| `hackstore` | [hackstore.mx](https://hackstore.mx/) | Películas, series y anime | LAT | `/wp-api/v1/search` → `single` → `episodes/list` → `player?postId=` → Vimeos/VideoApp/VOE/StreamWish |
| `gnula` | [gnula.la](https://gnula.la/) | Películas, series y anime | LAT | `/wp-api/v1/search` → `player?postId=` → Vimeos/VideoApp (duplica episodios: se prueba la copia con servidores) |
| `cinecalidad` | [cinecalidad.org](https://cinecalidad.org/) | Películas, series y anime | LAT / dual | `/wp-api/v1/search` → `player?postId=` → Vimeos/VideoApp/VOE |

> Los plugins solo **buscan streams y subtítulos**: no añaden catálogos, pósters
> ni metadatos.

## Subtítulos (van con el vídeo)

Los trece plugins devuelven, además de los streams, la lista de subtítulos:

1. Cada stream lleva `subtitles: [{ url, language, name }]`, así el reproductor
   los ofrece aunque no tengas add-ons de subtítulos. (`name` es el campo que
   lee la app; `label` era nuestro y la app lo descartaba.)
2. El manifest declara `"resources": ["stream", "subtitles"]`, por lo que Nuvio
   también llama a `getSubtitles(type, id, context)` y los muestra en la lista
   de subtítulos del reproductor (Android y Apple TV).

La fuente es el add-on público **OpenSubtitles v3** (`opensubtitles-v3.strem.io`),
sin API key: se filtran `spa` (primero) e `eng`, máximo 12 por título, y el id se
resuelve desde `tmdb:<id>` con `external_ids` de TMDB (`lib/subs.js`). SoloLatino
añade antes los `.vtt` que publique su propio player. Si OpenSubtitles no
responde, el stream sale igual, sin subtítulos.

## Familia `wp-api` (v2.3.0): seis sitios, un solo módulo

Cuevana 3, LaMovie, Hackstore, Gnula, Cinecalidad y PelisJuanita salen del mismo
tema de WordPress y exponen **la misma API**, así que la cadena vive una sola vez
en `lib/wpfamily.js`:

```
/wp-api/v1/search?q=&page=&postType=movies|tvshows|animes   -> { posts:[…] }
/wp-api/v1/single/<tipo>?slug=&postType=                     -> ficha con _id
/wp-api/v1/single/episodes/list?_id=&season=&postsPerPage=60 -> episodios con _id
/wp-api/v1/player?postId=&demo=0                             -> { embeds:[…] }
```

Cada plugin nuevo son ~50 líneas: dominio, cabeceras y llamada al módulo. Añadir
otro sitio de la familia es copiar uno y cambiar `BASE`.

Detalles que costaron un bug y ya están resueltos en el módulo:

- La búsqueda devuelve fichas `type: "episodes"` mezcladas; sin filtrarlas,
  «breaking bad» devolvía «Temporada 5 Episodio 16» en vez de la serie.
- **Gnula duplica los episodios** («Temporada 1 Episodio 1» dos veces) y sólo una
  copia tiene servidores: `episodeIds` devuelve todas y se prueba en orden hasta
  que una responda.
- El API lista su propio `BASE/embed.html?…` como si fuera un reproductor; sólo
  devuelve otra página HTML, así que se descarta.
- `vimeos` rechaza cualquier `Referer` (403): a sus streams se les quita.

### Candidatos revisados y descartados

| Sitio | Veredicto |
|---|---|
| hackstore.mx | **añadido** — películas, series y catálogo de anime aparte; `/player` da `vimeos` + `videoapp.zip` |
| gnula.la | **añadido** — verificado en películas y T1E1 de Breaking Bad |
| cinecalidad.org | **añadido** — verificado en películas y series |
| pelisplushd.bz | no añadido: los enlaces sólo existen tras JS (`iframesOf` no los ve) y su reproductor es Embed69, que ya cubre FlixLatam |
| cinecalidad.rs / .my | espejos con otra web (iframes, no API); la API vive en `.org` |
| pelisplus.lat | retirado por ACE (página de copyright) |
| pelisfox.tv · repelishd.tv · seriesmetro.net · pelispedia2.lat | no responden / 500 / muro anti-bot |
| gnula.nu | anti-bot de un CDN; no es el mismo sitio que gnula.la |
| zona-leros, latanime | ya estaban; sólo descargas/403 según el caso |

## Diagnóstico: por qué "no funciona" (v2.2.0 → v2.3.0)

Revisión de la cadena completa contra los sitios reales y contra el runtime de
Nuvio (`NuvioMedia/NuvioMobile`). Tres fallos eran **nuestros** y están
corregidos:

| Síntoma | Causa | Arreglo |
|---|---|---|
| CineHax devuelve 0 streams | Desde finales de 2025 la ficha ya no publica la lista de servidores (se pinta por JS) y el **único** reproductor es UnLimPlay. Además `plugins/cinehax.js` descartaba `unlimplay.com` como si fuera publicidad. | `lib/resolvers.js` gana `resolveUnlimplay` (`/f/embed/…` → `/api/v1/…`), y CineHax cae a `unlimplay.com/f/embed/movie/<tmdb>` cuando el HTML no trae embeds. |
| FlixLatam sale vacío en películas | Su reproductor es **Embed69**, que sirve dos formatos: `dataLink` cifrado (ya soportado) y la página `/video/<imdb>` con `playServerVast('<url>')` por servidor. `resolveGeneric` sólo entendía el primero. | `resolveGeneric` parsea también `playServerVast`/`SLD_*` con `parseVideoPage`. |
| Los subtítulos salen sin nombre | `lib/subs.js` emitía `label`; el contrato de Nuvio es `PluginSubtitleResult{url, language, name, headers}`. | Se emite `name` (y se conserva `label`). |

Además, la clave de TMDB ahora se lee de `globalThis.TMDB_API_KEY` —la que
inyecta la app— con la de reserva como respaldo, en lugar de una constante
propia que tapaba la del usuario.

## Diagnóstico: el plugin encuentra streams pero al reproducir da **403**

Es el síntoma más reportado y **no es un fallo del scraping**. Son dos peticiones
distintas y la segunda la hace la app, no el plugin:

| Fase | Quién pide | Con qué cabeceras |
|---|---|---|
| Buscar | el plugin (`fetch` en QuickJS) | las que arma `core.request` / el resolver |
| **Reproducir** | **el reproductor de Nuvio** (ExoPlayer/libmpv) | **sólo** `stream.headers` → `behaviorHints.proxyHeaders.request` |

Si al resolver el `.m3u8` iba bien pero esas cabeceras se emiten mal, la lista
de streams sale perfecta y el CDN contesta **403** en cuanto el reproductor pide
el manifiesto o el primer segmento. Las cuatro causas que había en el código:

1. **`Referer` de más.** `vimeos`/`vimeus` (el CDN de Cuevana, LaMovie,
   Hackstore, Gnula, Cinecalidad, SoloLatino, ZonaLeRoS y VideoAPI) rechazan
   cualquier `Referer`/`Origin`: la URL va firmada y el Referer la invalida.
2. **`Referer` de menos.** VidHide, StreamWish, Filemoon, VOE y Netu lo exigen;
   sin él, 403. Y los providers emitían un `User-Agent` duplicado (dos claves
   con distinto *casing*), que algunos CDN también rechazan.
3. **HLS sin extensión tratado como MP4.** Muchos manifiestos no acaban en
   `.m3u8` (`/hls2/<id>/_h/index-v1-a1`, `?type=m3u8`, `/playlist/…`).
   `makeStream` los marcaba `type: "mp4"` y la app los abría como MP4: el CDN
   responde 403/404 y el reproductor se queda sin vídeo.
4. **El host del grant reescrito (la causa de la v0.0.4).** vimeos firma la URL
   en un host concreto —un shard (`s10.vimeos.net`), el principal o el alias
   `vimeos.zip`— y sólo ese host entrega el medio. `resolveVideoApp()` pasaba la
   URL por `normalizeVimeosHost()`, que la reescribía a `vimeos.net` (o a
   `sN.vimeos.net` cuando veía `?srv=sN`); el CDN contestaba entonces
   **403 de nginx** aunque la credencial fuera válida. Comprobado con el mismo
   grant y las mismas cabeceras, cambiando sólo el host:

   | URL pedida | Resultado |
   |---|---|
   | `https://s10.vimeos.net/hls2/…/master.m3u8` (el grant) | **200** · `#EXTM3U` |
   | `https://vimeos.zip/hls2/…/master.m3u8` (el grant) | **200** · `#EXTM3U` |
   | el mismo path en `https://vimeos.net/…` | **403** nginx |
   | `https://s11.vimeos.net/…` (lo que salía de `srv=s11`) | ni conecta |

   `srv` es metadato del emisor, no una instrucción de host. Ahora
   `normalizeVimeosHost()` no toca el host. Además el CDN **exige**
   `User-Agent`: sin él responde 403 aunque la credencial sea correcta, y
   `core.playbackHeaders()` siempre emite uno.

Desde la **v0.0.3** la decisión de cabeceras vive en un solo sitio, `core.playbackHeaders()`,
y `makeStream()` la aplica a **todos** los streams, así que ningún provider
puede volver a emitir un `Referer` prohibido:

| CDN | `Referer` | `Origin` | otras |
|---|---|---|---|
| vimeos / vimeus / `*.vimeos.zip` | **nunca** | nunca | `X-XVS-Playback: <credential>` cuando el player lo pide |
| vidhide, streamwish, filemoon, voe, netu, streamtape… | **sí**, el del embed | — | — |
| resto | el del embed | — | sólo un `User-Agent` |

### Cómo saber cuál de las tres es en tu caso

```bash
cd nuvio-plugins
npm run test:live -- --provider=cuevana --id=550 --type=movie --probe --headers
```

`--headers` imprime las cabeceras **exactas** que recibe el reproductor y
`--probe` pide el manifiesto al CDN con ellas. Si da 403, prueba solo dos
variantes y lo dice:

```
· Cuevana3 · Vimeos | 1080p · ... | ⚠️ HTTP 403 · sin Referer: HTTP 200 · solo User-Agent: HTTP 403
```

- **403 en todas**: URL caducada/firmada por sesión — vuelve a buscar el título
  (el plugin no cachea los streams) o el CDN cambió su firma.
- **200 al quitar el `Referer`** (o al añadirlo): es cabecera, no código — pasa
  el `--headers` y se corrige en `core.playbackHeaders()`.
- **200 aquí y 403 en el móvil**: el CDN está bien y es la app la que no manda
  las cabeceras. Ocurre con **reproductor externo** (VLC, MX Player, Just
  Player…: no reciben `proxyHeaders`) y con descargas; también si en Nuvio el
  stream se abre como MP4 (revisa que salga `m3u8` en el listado).

### Cómo interpretar la prueba en vivo

Los resultados de `Prueba en vivo` cambian entre ejecuciones porque dependen
del catálogo, disponibilidad y filtros anti-bot de cada sitio. **SKIP** significa
que el título no está disponible o que el sitio bloqueó al runner; no demuestra
por sí solo un error del provider. **FAIL** indica una excepción o un stream
mal formado y sí requiere revisar el código.

Cada fila con streams añade además un sondeo del CDN con las cabeceras exactas
del reproductor: **▶ reproducible** (responde vídeo) o **⛔ no reproducible
(HTTP 403/…)**, y al final se listan los casos con fuentes pero sin medio. No
rompe el job —un CDN puede bloquear la IP del runner y servir bien en el móvil—,
pero es la señal que delata un fallo como el del host de vimeos: la lista de
fuentes se veía perfecta y ninguna URL se podía abrir. Consulta el resumen del run más
reciente para ver el estado actual de cada sitio; no se mantienen cifras
históricas como si fueran resultados vigentes.

### Cómo instalar (la otra mitad del problema)

Los plugins **sólo existen en el build sideloaded** de Nuvio, no en Play Store
ni App Store. Y el `manifest.json` debe ser alcanzable **por HTTP** desde el
teléfono:

```
https://raw.githubusercontent.com/noe359866-code/streamflix-web-V2/main/nuvio-plugins/manifest.json
```

La URL `raw` de arriba es la ruta canónica para este repositorio y no depende
de que GitHub Pages esté habilitado. El workflow detecta si Pages está
configurado y publica una copia allí cuando está disponible.

## Instalación en Nuvio

Los plugins solo funcionan en la **versión sideloaded** (APK de GitHub Releases o
build propio), no en la de Play Store/App Store.

1. Sube esta carpeta a un repo público de GitHub (por ejemplo `tu-usuario/nuvio-latam-plugins`).
2. En Nuvio: **Ajustes → Contenido y descubrimiento → Plugins → Añadir repositorio**.
3. Pega la URL del manifest:
   ```
   https://raw.githubusercontent.com/TU_USUARIO/TU_REPO/main/manifest.json
   ```
   (ajusta la rama y la ruta según dónde quede la carpeta).
4. Refresca el repositorio y **activa los providers** que quieras (el manifest
   los trae encendidos; apaga los que no uses).
5. Verifica que **Enable plugin providers globally** esté encendido y abre una
   película o un episodio: los resultados aparecen junto a los de tus addons.

Para probar sin subir nada: **Ajustes → Developer → Plugin Tester**, carga
`providers/moviemaster.js` por URL (o pega el archivo) y usa un TMDB ID.

## Desarrollo

```bash
cd nuvio-plugins
npm install            # esbuild + quickjs-emscripten (ambos de desarrollo)
npm run build          # plugins/*.js -> providers/*.js (transpila async/await)
npm run build -- flixlatam
npm run check          # falla si queda async/await en la salida
npm test               # sin red: 58 pruebas (crypto, base64, packer, dataLink, video-page, videoapp, subtítulos, presupuestos, path traversal) + integración con fetch simulado
npm run validate       # manifest + bundles: campos, exports y APIs prohibidas
npm run test:sandbox   # ejecuta cada provider en QuickJS, sin atob/Buffer/process
npm run test:all       # build + check + unitarias + validación + QuickJS
npm run serve          # http://0.0.0.0:3000/manifest.json para el Plugin Tester
node dev/live.js       # EN VIVO contra los sitios (necesita red; ver más abajo)
```

### Presupuesto de tiempo por búsqueda

Cada provider prueba varios títulos y tipos de post **en serie** contra el sitio,
y cada petición lleva su propio `timeout`. Sin un tope global eso podía sumar
más de un minuto (LaMovie: 2 tipos × 3 slugs × 11 s + 4 búsquedas × 11 s), y
Nuvio corta el provider antes de que devuelva nada. Por eso cada búsqueda crea

```js
var budget = core.deadline(9000);
if (budget.expired()) return Promise.resolve(null);
return budget.guard(core.request(url, opts), []);
```

`guard()` resuelve el valor por defecto si se acaba el tiempo, así que la cadena
para pronto y el provider responde con lo que haya encontrado.

### Por qué hay un sandbox de QuickJS

Nuvio ejecuta los providers en **QuickJS**, no en Node. Node sí tiene `atob`,
`btoa`, `Buffer` y `TextDecoder`, así que un provider puede pasar todas las
pruebas locales y fallar en el teléfono con
`ReferenceError: 'atob' is not defined` (pasaba en LatAnime y ZonaLeRoS).
`npm run test:sandbox` carga cada bundle en un QuickJS real con la API mínima
de la app (`fetch`, `console`, `setTimeout`) y comprueba que:

- el módulo evalúa y exporta `getStreams`/`getSubtitles`;
- con `fetch` devolviendo 404, `getStreams` resuelve `[]` (no lanza, no cuelga);
- todo stream que llegue tiene `name`, `title`, `url` y `quality`.

`npm run validate` además rechaza `atob()`, `Buffer`, `process`, `TextDecoder`,
`AbortController`, `String.normalize("NFD")`, `require()` en runtime y
`async/await` en el código compilado.

Prueba real contra los sitios (desde la compu, no dentro de la app):

```bash
npm run test:live -- --provider=pelisjuanita --id=1399 --type=tv --season=1 --episode=1
npm run test:live -- --provider=flixlatam   --id=912649 --type=movie --probe
npm run test:live -- --all --id=550 --type=movie
npm run test:live -- --provider=cuevana --id=1399 --type=tv --season=1 --episode=1 --subs
```

`--probe` pide la primera URL con `Range: bytes=0-2048` para confirmar que el
CDN responde (y si el cuerpo empieza con `#EXTM3U`). `--subs` llama a
`getSubtitles(type, "tmdb:<id>", {…})` y lista lo que llega.

### GitHub Actions

Cada push corre **Pruebas** (`.github/workflows/pruebas.yml`): dos trabajos en
paralelo, **Compilar providers** (`npm run build` + `npm run check` +
`npm run validate` + `npm run test:sandbox`) y **Pruebas sin red** (`npm test`:
58 pruebas). Los dos dejan su salida en el **resumen del run**, así que al
lanzarlo a mano (*Actions → Pruebas → Run workflow*) se ve el resultado sin
abrir los logs. En `main` se suma **publicar**, que deja `manifest.json` y
`providers/` en GitHub Pages:

```
https://TU_USUARIO.github.io/streamflix-web-V2/manifest.json
```

### Prueba en vivo (desde Actions)

`Pruebas` no sale a internet: usa un `fetch` simulado. Eso mantiene el CI rápido
y estable, pero no detecta que un sitio cambie su HTML. Para eso está
**Prueba en vivo** (`.github/workflows/vivo.yml`), que se lanza a mano
(*Actions → Prueba en vivo → Run workflow*, opcionalmente con un solo provider):

```bash
node dev/live.js              # los 13 providers
node dev/live.js cuevana      # uno solo
```

Pide a TMDB los títulos y llama a `getStreams()` de verdad contra
cuevanas3.pro, pelisjuanita.org… y comprueba que cada stream tenga forma válida
(url de vídeo + calidad). Tres resultados posibles:

| | Significado |
|---|---|
| **PASS** | hay streams y son reproducibles |
| **SKIP** | el sitio no tiene el título o bloqueó al runner (WAF/403) — no rompe el job |
| **FAIL** | excepción de nuestro código o stream mal formado — **sí** rompe el job |

Cuando un provider da 0 streams, el SKIP dice **por qué** (TMDB respondió, el
sitio devolvió 403, o sirvió una página de Cloudflare), así que se distingue un
cambio de HTML —que sería un bug nuestro— de un bloqueo del sitio.

La tabla completa queda en el resumen de cada run. `SKIP` no es un fallo:
el objetivo es detectar errores del plugin, no castigar a un sitio por sus
bloqueos, ausencia del título o caídas temporales.

Para que Pages funcione: **Settings → Pages → Build and deployment → Source:
GitHub Actions** (una sola vez). Si no está habilitado, el trabajo **publicar**
ya no rompe el CI: avisa en el resumen del job y se sigue usando la URL raw
(la que funciona igual para instalar en Nuvio):

```
https://raw.githubusercontent.com/TU_USUARIO/streamflix-web-V2/main/nuvio-plugins/manifest.json
```

Las pruebas no necesitan ninguna clave ni red: usan un `fetch` simulado y un
QuickJS embebido, así que no dependen de que los sitios estén arriba.

### Estructura

```
manifest.json          lista de providers que lee Nuvio
plugins/*.js           código fuente (un archivo por provider)
providers/*.js         salida compilada — es lo que descarga Nuvio
lib/core.js            HTTP con timeout/reintentos, TMDB, normalización, scoring
lib/crypto.js          SHA-256, AES-256-CBC, HMAC, base64 (JS puro)
lib/resolvers.js       embed69/vidurl (dataLink y video-page), P.A.C.K.E.R.,
                       VidHide, Vimeos/vimeus, videoapp.mov, VOE, netu
lib/players.js         player de MovieMaster (PM_UI → /servers → /video)
lib/wpfamily.js        cadena completa de los sitios WordPress + wp-api/v1
                       (Hackstore, Gnula, Cinecalidad y compañía)
lib/subs.js            subtítulos es/en de OpenSubtitles v3 + attach() a los streams
build.js               esbuild CJS, target es2016 (generadores en vez de async/await)
dev/test.js            prueba en vivo contra los sitios
dev/offline.test.js    pruebas sin red (+ integración con fetch simulado)
dev/validate.js        manifest + bundles: campos, exports y APIs prohibidas
dev/sandbox.js         ejecuta cada provider en QuickJS (el motor real de Nuvio)
dev/serve.js           servidor local para el Plugin Tester
.github/workflows/     CI: build + test en cada push, Pages en main
```

### Reglas del runtime (por qué el código se ve así)

- **Nada de `async/await` a mano** en `providers/`: Hermes lanza
  `SyntaxError: async functions are unsupported`. `build.js` transpila a
  generadores con `esbuild --target=es2016`.
- **Sin** `require()` dinámico, `Buffer`, `crypto`, `URL`, `URLSearchParams`,
  `TextDecoder`, `AbortController` ni `Headers`.
- **Sin `atob`/`btoa`**: el QuickJS de Nuvio no los expone (Node sí, y por eso
  el fallo no salía en local: rompía LatAnime y ZonaLeRoS en el teléfono). Todo
  el base64 está en `lib/crypto.js` (`b64ToUtf8`/`utf8ToB64`), y
  `npm run test:sandbox` lo verifica dentro de QuickJS.
- **Sin `String.prototype.normalize("NFD")`**: tampoco existe; se usa
  `core.normalize`, que quita los acentos a mano.
- Los timeouts se hacen con `Promise.race` + `setTimeout` (`core.withTimeout`).
- El SHA-256/AES/HMAC están escritos a mano en `lib/crypto.js`.
- Cada provider devuelve `[]` (nunca lanza) si el sitio cambia o está caído.

### Formato del stream

```js
{
  name: "FlixLatam · VidHide",     // proveedor + servidor
  title: "1080p · VidHide",         // calidad + idioma/servidor
  url: "https://…/master.m3u8",
  quality: "1080p",
  headers: { "User-Agent": "…", Referer: "…" },
  provider: "flixlatam",            // id del scraper
  type: "m3u8"                      // m3u8 | mp4 | mkv | torrent
}
```

Cada subtítulo adjunto lleva `{ url, lang: "spa", language: "es", label }`.

## Estado y mantenimiento

Estos sitios cambian de dominio, de player y de ofuscación sin avisar. Lo que
puede romperse primero:

- **FlixLatam**: el esquema `dataLink` + `LINK_CHALLENGE`/`LINK_SALT`. Si cambia,
  revisa `deriveKey()`/`parseVidurlPage()` en `lib/resolvers.js`. También existe
  el respaldo por iframes (`/vidurl/`, embed69, VOE, netu).
- **MovieMaster**: el handshake `PM_UI → /servers → /video`. Los endpoints están
  en `lib/players.js`.
- **El host del grant de vimeos** (`resolveVideoApp()` / `normalizeVimeosHost()`
  en `lib/resolvers.js`): la URL firmada sólo se sirve desde el host exacto que
  devuelve el player (`s*.vimeos.net`, `vimeos.net` o `vimeos.zip`). Nunca se
  reescribe. Si vuelve a aparecer «la lista sale pero no reproduce», lo primero
  es `npm run test:live -- --provider=videoapp --id=550 --probe --headers`:
  `grant original -> 200` y `host vimeos.net -> 403` significa que alguien
  volvió a tocar el host.
- **PelisJuanita**: API REST estable, pero el `player_url` apunta a
  `videoapp.mov`, que a su vez embebe Vimeos/VideoAPI. Ese flujo (iframe →
  vimeos → formulario `#playback` por POST → m3u8, con la cabecera
  `X-XVS-Playback` cuando el CDN la exige) vive en
  `resolveVideoApp()`/`submitPlaybackForm()` de `lib/resolvers.js`; si ese host
  desaparece, el provider devuelve vacío.
- **SoloLatino**: el token de `server-btn` (`POST /api/player-url` con
  `X-CSRF-TOKEN`) y, si el sitio cambia, el respaldo `embed69.org/video/<imdb>`
  (la ruta `/f/<imdb>` antigua se prueba como segundo intento).
- **Cuevana 3 / LaMovie**: el API `wp-api/v1` (`search`, `single`,
  `single/episodes/list`, `player`). Si lo cierran, quedan el HTML de búsqueda
  (respaldos ya incluidos) y los resolvers de los embeds.
- **LatAnime**: los `data-player` en base64 y la lista `col-6 my-3` del buscador.
- **ZonaLeRoS**: es un sitio de **descargas**, así que lo online depende de lo
  que incruste cada ficha: las películas piden `POST /api/calidades`
  (`calidad_id` + `_token`) y los episodios traen los `<iframe>` de
  `#option0..3`. Los enlaces del API vienen en ROT13+Base64 (a veces apuntan a
  un acortador `anomizador.zona-leros.com` que termina en zpaste/MEGA y NO es
  reproducible); si no hay player, el provider devuelve los `.torrent` que la
  ficha publique. El gate de "desactive su ADBLOCK" solo esconde los botones de
  descarga: los datos siguen en el HTML/API.
- **Todos**: si un CDN cambia de host o empieza a pedir otra cabecera, el único
  punto a tocar es `core.playbackHeaders()` (`lib/core.js`): `NO_REFERER_HOSTS`
  y `NEEDS_REFERER_HOSTS`. `npm run validate` falla si un provider emite un
  `Referer` hacia vimeos o si un HLS sin extensión se marca como MP4.
- **Todos**: si OpenSubtitles v3 cambia de host, se ajusta `OS_BASE` en
  `lib/subs.js`; el vídeo sigue funcionando sin subtítulos.
- **VideoAPI**: el catálogo (`videoapp.mov`) está indexado por el id de TMDB, así
  que no hay buscador que se pueda romper: película `/e/movie/<id>` y serie
  `/e/tv/<id>/<temporada>/<episodio>`. El player sirve un intersticial con el
  formulario `#playback`; tras el POST aparece el `.m3u8` del CDN (y a veces
  exige la cabecera `X-XVS-Playback`, que ya aplica `lib/resolvers.js`). Se
  prueban los dos hosts (`videoapp.mov` y `videoapp.zip`) por si uno cae.
- **CineHax**: igual que VideoAPI, se indexa por el id de TMDB y **el slug es
  decorativo** (con `/pelicula/912649-x/` devuelve la ficha correcta), así que
  tampoco necesita buscador. Su valor es la cantidad de servidores: la ficha de
  Breaking Bad T1E1 anunciaba 20 entre Vimeos, VidHide, StreamWish, VOE,
  FileMoon y StreamTape, todos con resolver propio. Los enlaces van en
  atributos `data-*` (algunos en base64); `embedsOf` los recoge y descarta
  publicidad y enlaces del propio sitio. **Desde Actions da
  `HTTP 200 [WAF-Cloudflare]`**: el muro de Cloudflare sólo aparece en IPs de
  datacenter, así que en el móvil del usuario funciona y por eso se conserva
  (mismo criterio que MovieMaster).
- **Youplex** (retirado): su backend devolvía `Scraper JSON HTTP 403` con
  `attemptedProviders: []` tanto en películas como en series. La web seguía en
  pie y mostraba la ficha, pero nunca el vídeo, así que se sustituyó por
  VideoAPI.

## Aviso

Este repo no aloja ni distribuye contenido: solo automatiza búsquedas en sitios
de terceros, igual que un navegador. Los derechos del contenido son de sus
titulares y el uso es responsabilidad de quien instala los plugins.
