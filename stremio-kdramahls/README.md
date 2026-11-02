# Hydra · Addon Stremio (solo streams)

## Configuración publicada prevista: 3.11.3 — players + doramas

Se mantienen Vimeus, VideoAPI, FacilitoPlay y UnlimPlay y se activan **9 webs
adicionales de doramas**: DoramasYT, DoramasFlix, DoramasFlix.in, Doramasia,
TuDorama, DoramaExpress, DoramasFlix.beer, DoramasPrincess y DoramasLat.
Son **13 fuentes seleccionables/activas** con el scraper habilitado. Las demás
fuentes históricas permanecen fuera de las consultas normales.

Los hosts de los cuatro players usan conexión directa por defecto, de acuerdo
con las sondas de GitHub Actions. Los doramas y CDN de terceros mantienen el
proxy existente; esto no garantiza que un CDN con sesión/IP vinculada acepte
el cambio de salida. `HYDRA_PLAYERS_DIRECT=0` restaura proxy también para esos
hosts. Se respetan los orígenes personalizados de cada player. FacilitoPlay
sigue siendo enlace externo, no extracción HLS/MP4.

Las secciones históricas de abajo corresponden a configuraciones anteriores.


## Revisión de extracción HLS/MP4 — 3.11.2

- Vimeus, VideoAPI y UnlimPlay usan el scraper compartido. Se siguen HTML,
  iframes y configuraciones estáticas con un presupuesto global de tiempo y
  de intentos (también cuentan los errores). No se ejecuta JavaScript arbitrario
  ni se garantiza resolver players que requieran un navegador o una sesión.
- Se continúa buscando el formato pendiente si una página trae solo MP4 o solo
  HLS y hay configuraciones/iframes adicionales. Se respetan filtros de formato
  también al llegar a un medio mediante redirección.
- Se reconocen URLs sin extensión cuando HTTP confirma MIME HLS o vídeo.
  `application/octet-stream` sin extensión no se anuncia como MP4.
- Se conservan las cabeceras encontradas por los resolvers. Los MP4 con
  Referer/Origin/Cookie usan el relay firmado automáticamente; sin relay se
  entregan con `proxyHeaders`. Los archivos sin estas cabeceras siguen directos.
- FacilitoPlay continúa **solo como enlace externo**, no como extractor HLS/MP4.
- Se rechazan IDs TMDB malformados en VideoAPI/FacilitoPlay y se validan los
  destinos de redirección HTTP del scraper con el filtro anti-SSRF. Esto no es
  una garantía contra DNS rebinding: el filtro actual valida URLs/hosts.

Validación local: **420 pruebas pasan**, con red inyectada para reproducir
MIME, formatos separados, errores, redirecciones privadas y timeouts.
**No se ha verificado la disponibilidad real de los cuatro hosts desde este
entorno**, cuya salida de red no permite esos dominios. Las rutas de UnlimPlay
siguen basadas en el cliente público citado abajo, no en una prueba en vivo.

Prueba desde el host de despliegue (usa la configuración de proxy del servicio):

```sh
cd stremio-kdramahls
npm run probe:selected -- 550          # película TMDB
npm run probe:selected -- 1396 1 1     # serie, temporada y episodio
```

La sonda imprime solo conteos y motivos, sin URLs de reproducción ni claves.
Sale con código 1 si alguna de las tres fuentes de extracción no entrega HLS/MP4;
FacilitoPlay se reporta aparte como enlace externo. Un resultado vacío puede
significar título no disponible, player dinámico, bloqueo o fallo de red; no
prueba por sí solo que todas las rutas estén rotas. Pendiente desplegar 3.11.2.


## Fuentes activas — selección actual

Solo se consultan **Vimeus (`vim`), VideoAPI (`vap`), FacilitoPlay (`fpy`) y
UnlimPlay (`ulp`)**. Las referencias históricas a 31 fuentes más abajo ya no
representan la configuración activa. `ADDON_SOURCES` solo puede reducir esta
lista; no reactiva proveedores retirados. Sus módulos se conservan para pruebas
y utilidades internas, sin ejecutarse en las consultas normales del addon.

UnlimPlay usa `/play/embed/movie/<TMDB>` y
`/play/embed/tv/<TMDB>?season=<T>&episode=<E>`; se puede cambiar el origen con
`UNLIMPLAY_BASE`. Las rutas se contrastaron con el cliente público
[DIAZGZA/lg-webos-kast](https://github.com/DIAZGZA/lg-webos-kast/blob/master/app/src/main/java/com/kastlg/app/data/tv/PlaybackUrlBuilder.kt).
La extracción HLS/MP4 usa el scraper compartido; su disponibilidad real requiere
verificación en el servidor publicado. FacilitoPlay sigue como enlace externo,
no como HLS directo. Si se apaga el scraper, solo queda este enlace externo
(salvo que se habiliten iframes para depuración).


Addon de Stremio que **solo devuelve streams**. No añade catálogos ni fichas:
no vas a ver listas nuevas ni búsquedas dentro del addon.

> **Cómo funciona:** abres cualquier serie en Stremio → el addon recibe
> el ID de IMDb (`tt1234567` o `tt1234567:1:3`) → resuelve el título real
> (incluido el título en español) → lo busca en **DoramasYT**, **DoramasFlix**
> (`.co` y `.in`), **Doramasia**, **TuDorama**, **DoramaExpress** y
> **DoramasFlix.beer**, y consulta **Embed69** (IMDb), **CineHax**,
> **FreePelis**, **Mundo Donghua**, **PelisPedia** y **AnimeD23**. También
> puedes pegar directamente la URL de una ficha/capítulo en `/extractor`, sin
> pasar por IMDb → el extractor devuelve
> **todo lo que Stremio pueda reproducir**: **HLS (`.m3u8`)**, **archivos
> directos** (`.mp4`, `.m4v`, `.mkv`, `.webm`, `.mov`, que el reproductor
> nativo abre sin proxy) y, como plan B, la ficha pública de FreePelis en
> `externalUrl`. **Los iframes no se envían a Stremio** (`HYDRA_EMBEDS=1` los
> reactiva solo para depurar); v3.10.0 activa **todo por defecto**: scraper
> HLS/MP4 en los 4 players y FacilitoPlay como enlace externo que se abre en el
> navegador. **v3.11.0** añade el relay firmado de manifiestos/segmentos por el
> proxy saliente. El addon ya no es "solo HLS": la extensión del enlace manda.
> Lo que no es vídeo (una web, un `.zip`) se sigue descartando.

## Hydra: marca neutra y todas las fuentes activas (v3.11.0)

- El manifiesto se llama **Hydra** (`id: com.streamflix.hydra`) y su descripción
  es genérica. El logo es el de la hidra de cinco cabezas.
- **Las 31 fuentes están activas por defecto** (v3.10.0): las 27 históricas
  más Vimeus, TukiPlay, VideoAPI y TONPlayer con scraper HLS, y FacilitoPlay
  como enlace externo. No hay exclusiones experimentales ni desactivaciones
  implícitas. `ADDON_SOURCES` queda como filtro explícito y opcional solo para
  depurar. El tope de streams es **32** (`MAX_STREAMS`).
- Los nombres de los proveedores **no se muestran** en el manifiesto, la
  landing, `/health`, la web ni en `name`/`title`/`description` de los streams
  que ve Stremio. Siguen en el código, los logs y esta documentación técnica.
  `/debug/<imdb>?reveal=1` (o `HYDRA_DEBUG_REVEAL=1`) los revela para depurar.
- `npm run check:live` verifica todo esto contra el addon **publicado**:
  `id`/`name`, ausencia de nombres de proveedores en manifiesto, landing,
  `/extractor`, `/health` y streams, el extractor directo sin red, el caso sin
  red de FacilitoPlay, el estado del proxy (**sin usuario/contraseña en
  claro**), el rechazo de tokens inválidos en `/relay` y las **31 fuentes
  activas** (27 si se apaga el scraper a mano).
- **v3.10.0 · todo activo + proxy**: el scraper de `lib/embedScraper.js` pasa a
  estar **encendido por defecto**, las 31 fuentes entran en cada búsqueda y
  FacilitoPlay se entrega como `externalUrl` (sin iframe, sin red a su player).
  `lib/proxy.js` añade salida HTTP/SOCKS5 para evadir bloqueos de IP de
  datacenter. **v3.10.1**: por petición explícita, la configuración real del
  proxy vive en `proxy.config.json` del repo y BeamUp la usa sin secrets;
  `/health` redacta las credenciales. **v3.11.0**: `lib/mediaRelay.js`
  retransmite HLS/MP4 con URLs firmadas, reescribe playlists, aplica
  `Referer`/`Origin` y sale por el proxy. **402 tests**.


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

1. Despliega el addon (ver abajo) y copia la URL del manifiesto.
   El despliegue actual, comprobado el 2026-11-01, es:
   `https://7e2a912be9c9-kdrama-hls.baby-beamup.club/manifest.json`
2. En Stremio: **Addons → Pegar URL del addon** (icono de pegar arriba a la derecha).
3. Abre una serie y elige un stream de **Hydra**.

Los streams usan **marca neutra**: nunca aparece el nombre de una fuente.
Arriba se ve formato y calidad; debajo audio, episodio y un número de enlace
para distinguir opciones:

```
Hydra · 720p · HLS
Sub Español · E3 · Enlace 5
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

1. `Addons → Hydra → Actualizar` (o desinstalar y volver a instalar).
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
| `/health` | Estado del servicio (si devuelve HTML de BeamUp con **Host Error**, el contenedor está dormido o caído) |
| `/diagnostico` | Comprobación guiada en el navegador: host vivo, manifiesto correcto y cuánto tarda la lista de streams |
| `/extractor` | Formulario para pegar la URL de una ficha/capítulo/reproductor y extraer HLS + MP4 sin ID de IMDb |
| `/extract?url=…&format=mp4` | La misma extracción en JSON (`hls[]`, `mp4[]`, `streams[]`, `diag`). `?reveal=1` muestra las fuentes |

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
`[TuDorama]`, `[IMDb]`) muestran el mismo recorrido.

## Fuentes

| Clave | Web | Búsqueda | Ficha | Capítulo |
|---|---|---|---|---|
| `dyt` | DoramasYT | `/buscar?q=` | `/dorama/<slug>` | `/ver/<slug>-episodio-<n>` |
| `dfx-dfx` | DoramasFlix | GraphQL + `/buscar?q=` | `/doramas/<slug>` | `/capitulos/<slug>-SxE` |
| `dfx-dfi` | DoramasFlix.in | GraphQL + `/?s=` | `/doramas-online/<slug>` | `/episodios/<slug>-SxE` |
| `dfx-dsa` | Doramasia | GraphQL + `/?s=` | `/doramas/<slug>` | `/capitulos/<slug>-SxE` |
| `wp-tdr` | TuDorama | `/?s=` | `/serie/<slug>/` | `/ver/<slug>-s<S>x<E>/` |
| `wp-dex` | DoramaExpress | `/?s=` | `/serie/<slug>/` | `/episodio/<slug>-<S>x<E>/` |
| `wp-dfb` | DoramasFlix.beer | `/?s=` | `/series/<slug>/` | `/episodios/<slug>-<S>x<EE>/` |
| `dtp` | DeTodoPelículas | `/?s=` | `/pelicula/<slug>/` · `/serie/<slug>/` | `/episodio/<slug>/` (SxE en la ficha) |
| `an-lat` | Latanime | `/buscar?q=` (plan B: `/animes?letra=X`) | `/anime/<slug>` | `/ver/<slug>-episodio-<n>` (`data-player` Base64) |
| `an-aj` | AnimeJara | `/catalogo/?q=` | `/anime/<slug>/` · `/movie/<slug>/` | `/episode/<slug>-<S>x<E>` (`const enlaces`) |
| `an-ia` | InfinityAnime | `/directorio/?s_keyword=` | `/<slug>/` | `/<slug>/episodio-<n>/` (`data-embed`) |
| `ct-lc` | LACartoons | `/?Titulo=` | `/serie/<id>` | `/serie/capitulo/<n>?t=<temporada>` (iframe ok.ru) |
| `ct-dm` | Danimados | `/?s=` | `/series/<slug>/` | `/episodios/<slug>-<S>x<E>/` (Dooplay `doo_player_ajax`) |
| `dr-prs` | DoramasPrincess | `/search/<texto>` | `/serie/<slug>-<id>` | `/serie/<slug>-<id>-<E>-season-<S>-episode` → `POST /ajax/embed` |
| `dr-lat` | DoramasLat | `/?s=` | `/tvshows/<slug>/` · `/movies/<slug>/` | `/episodes/<slug>-<S>x<E>/` (Dooplay `doo_player_ajax`) |
| `an-yt` | AnimeYT | `/wp-json/aniyt/v1/catalog/search?q=` | `/tv/<slug>/` · `/pelicula/<slug>/` | `/<post-id>/anime/<slug>-capitulo-<n>/` → Mytsumi → `videoTabs` |
| `pv-vpu` | VerPelículasUltra | `/index.php?do=search&subaction=search&story=` | `/<categoria>/<id>-<slug>.html` | `data-src` / `data-u` (base64) → iplayerhls, waaw1, vpge, streamwish |
| `pv-cv3` | Cuevana 3 | `/explorar?s=` | `/pelicula/<slug>` · `/serie/<slug>` | `li[data-server]` → `/?token=` → XOR(atob) → filemoon/dood/player propio |
| `pv-pj` | PelisJuanita | `/api/rest/v1/search?q=` | `/api/rest/v1/content/<kind>/<slug>` | `/api/rest/v1/episodes?item_id=` → `videoapp.mov` → Vimeos |
| `pv-lm` | LaMovie | `/wp-api/v1/search?q=` | `/peliculas/<slug>` · `/series/<slug>` | `/wp-api/v1/player?postId=` → Vimeos |
| `e69` | **Embed69** | *sin búsqueda*: va por ID de IMDb | `/video/<tt…>` · `/f/<tt…>` | `/video/<tt…>-<S>x<EE>` · `/f/<tt…>-<S>x<EE>` |
| `chx` | **CineHax** | *sin búsqueda*: va por ID de TMDB (plan B `/buscar/?q=`) | `/watch/?type=movie&id=<tmdb>` | `/watch/?type=tv&id=<tmdb>&season=<S>&episode=<E>` |
| `fpy` | **FacilitoPlay** | *sin búsqueda*: va por ID de TMDB | `/e/pelicula/<tmdb>` (enlace externo) | `/e/serie/<tmdb>/<T>/<E>` · `/e/anime/<tmdb>/<T>/<E>` (enlace externo) |
| `fpl` | **FreePelis** | `/?s=<título>` | `/pelicula/<slug>_<id>/?vod=1080p` | `/serie/<slug>_U<id>/temporada/<T>/capitulo/<E>/?vod=1080p` |
| `mdh` | **Mundo Donghua** | `/busquedas/?donghua=` (catálogo completo, filtrado en memoria) | `/donghua/<slug>` | `/ver/<slug>/<n>` (servidores empaquetados) |
| `ppd` | **PelisPedia** | `/?s=<título>` | `/pelicula/<slug>/` · `/serie/<slug>/` | `/capitulo/<slug>-temporada-<S>-capitulo-<E>/` (`trembed` → `fastream`) |
| `ad23` | **AnimeD23** | `/?s=<título>` | `/anime/<slug>/` | `/capitulo/<slug>-ep-<n>/` → `animed23.online/container.php` (SUB/LAT/CAST → Byse) |

Las tres primeras comparten motor (`lib/doramasflix.js`, plantilla Next.js +
API GraphQL); las tres siguientes usan el adaptador WordPress genérico
(`lib/wordpress.js`) y **DeTodoPelículas** tiene módulo propio
(`lib/detodopeliculas.js`) porque es la única que sirve **películas además de
series**. Las tres de **anime** comparten módulo (`lib/anime.js`): cada ficha de
esos sitios es una temporada (“Black Clover 2nd Season” y “Black Clover Latino”
son fichas distintas), y **AnimeJara** también tiene películas propias en
`/movie/<slug>/`. Las dos de **animación clásica** también comparten módulo
(`lib/cartoons.js`) y reutilizan el adaptador genérico porque solo tienen
series. Las cuatro de **cine en español** comparten módulo (`lib/pelis.js`), con
un adaptador propio en el pipeline porque sirven películas y series. El `label`
que aparece en cada stream es el de la web de la que sale, así que en Stremio se
distingue el origen.

### Anime: Latanime, AnimeJara e InfinityAnime

- **Latanime** ✅ buscador `/buscar?q=` (con reto de Cloudflare a IPs de
  datacenter), ficha `/anime/<slug>` con todos los episodios
  (`/ver/<slug>-episodio-N`) y reproductores en `data-player` (Base64:
  filemoon, lulustream, ok.ru, doodstream, mp4upload, embedv). Los que devuelven
  `.m3u8` pasan el resolvedor común. La búsqueda va por el listado alfabético
  `/animes?letra=X` (responde sin reto, ~30 fichas por página, se filtra en
  memoria); `/buscar?q=` funciona mejor pero un 403 suyo aparca el host entero
  20 min y dejaría sin ficha ni episodios a un sitio que sí responde, así que
  queda detrás de `LATANIME_BUSCAR=1`. El reproductor propio `/reproductor?url=`
  es un plan B opcional (`LATANIME_PROXY=1`). Probado: ok.ru → `.m3u8` 720p/1080p.
- **AnimeJara** ⚠️ WordPress con catálogo `/catalogo/?q=` (series **y**
  películas), ficha `/anime/<slug>/` o `/movie/<slug>/` y episodios
  `/episode/<slug>-<S>x<E>`. El HTML trae `const enlaces = [...]` con un
  **player intermedio** (`multiplayer.streamhj.top/…`) que a su vez lista los
  hosts reales con `playVideo("…")` (bysekoze, uqload, mega, ok.ru, streamtape…);
  el addon abre ese intermedio y resuelve los hosts. Es el sitio más agresivo
  con Cloudflare: sin IP residencial (o `ANIME_COOKIE` de un navegador ya
  validado) la mayoría de peticiones vuelven 403 y `/debug` lo marca con
  `challenge: true`.
- **InfinityAnime** ✅ WordPress con el tema FlexStream: buscador
  `/directorio/?s_keyword=`, ficha `/<slug>/` con un `fs-eprow` por episodio y
  episodios `/<slug>/episodio-N/` con botones `data-embed` agrupados en
  **Sub**/**Dub** (byseraguci —filemoon clonado—, abyss, vidara, mp4upload,
  streamtape). El idioma del grupo viaja como `audio` del stream.

### Animación clásica: LACartoons y Danimados

- **LACartoons** ✅ Rails. Buscador `/?Titulo=<texto>` (y categorías
  `/?Categoria_id=<n>`), ficha `/serie/<id>` con **varias temporadas**
  (`Temporada 1…N`) y capítulos `/serie/capitulo/<n>?t=<temporada>`. Cada
  capítulo monta su reproductor en un `<iframe>` (se descartan los de
  publicidad). Los capítulos antiguos siguen en **ok.ru** y van por el
  resolvedor común; los nuevos usan **CubeEmbed** (`cubeembed.rpmvid.com`),
  cuyo reproductor pide `GET /api/v1/video?id=<código>` y responde
  **hexadecimal cifrado con AES-128-CBC** (clave/IV fijos del player). El
  addon lo descifra con `crypto` nativo, lee la ruta `hlsVideo*` y pide el
  maestro para emitir una variante por calidad (1080p/720p/…) con sus
  subtítulos. El listado es clásico (Nickelodeon, Cartoon Network, Fox Kids,
  Hanna Barbera, Disney, Warner, Marvel…).
- **Danimados** ✅ WordPress con el tema **Dooplay**. Buscador `/?s=`, ficha
  `/series/<slug>/` (con `Temporada N` y enlaces
  `/episodios/<slug>-<S>x<E>/`) y episodios con la lista de opciones
  `li.dooplay_player_option` (`data-post` = id real del post, no el slug).
  El embed se pide con `POST /wp-admin/admin-ajax.php action=doo_player_ajax`
  (la ruta `dooplayer/v2` del tema responde vacía en este sitio) y devuelve
  `{"embed_url": "https://ok.ru/videoembed/…"}`; se reutilizan
  `parsePlayerOptions`/`embedFromJson` de `lib/detodopeliculas.js`.

Las dos son **solo series** (`supportsMovies: false`); no se anuncian para
películas de IMDb.

### Series y películas: DoramasPrincess, DoramasLat y AnimeYT

Tres módulos pequeños, uno por web, porque cada una resuelve el player a su
manera.

| Web | Cadena | Estado |
|---|---|---|
| **DoramasPrincess** (`dr-prs`) | `/search/<texto>` → ficha `/serie/<slug>-<id>` → episodios `/serie/<slug>-<id>-<E>-season-<S>-episode` → botones `data-embed` → `POST /ajax/embed id=<id>` → `<iframe src=…>` | ✅ series. *The Double* T1E1 → HLS 720p (vidhide). Solo series: el apartado de películas no tiene URLs estables verificadas |
| **DoramasLat** (`dr-lat`) | `/?s=` → `/tvshows/<slug>/` · `/movies/<slug>/` → `/episodes/<slug>-<S>x<E>/` → `li.dooplay_player_option` → `POST /wp-admin/admin-ajax.php action=doo_player_ajax` → `embed_url` | ✅ películas y series. *Misión secreta* → HLS 1080p (OK.ru). La opción `streamaly` responde 500 y se descarta sola |
| **AnimeYT** (`an-yt`) | API `/wp-json/aniyt/v1/catalog/search?q=` → ficha `/tv/<slug>/` → `/<post-id>/anime/<slug>-capitulo-<n>/` → iframe Mytsumi (`options.php`) → `azakuEncodedURL` (Base64) → `contenedor.php` → array `videoTabs` con OK.ru / Byse / rpmvid | ✅ anime. **HLS verificado** (*One Piece* T1E1 → 1080p en OK.ru) pasando por lector público. El sitio está detrás de un *managed challenge* de Cloudflare: cuando el reto gana, la fuente falla rápido y se queda sin resultados. Con `ADDON_SOURCES` se puede quitar |

**uTelevision** (`utelevision.to`) se evaluó y **no se registró**. Su catálogo
(más de 40 000 películas y 11 000 series en los sitemaps) responde bien y el
reproductor se resuelve con `GET /gStream?id=<server>|movie|imdb:<tt>&movie=…`,
pero devuelve siempre *wrappers* de terceros —`2embed.cc`, `smashystream.com`,
`databasegdriveplayer.xyz`, `vidsrc.me`, `player.vidplus.to`— que montan el
vídeo por JavaScript. Probados los cinco desde servidor: 404, página sin
`.m3u8` o reto de Cloudflare. Sin HLS verificable no entra.

### Películas y series en español: VerPelículasUltra, Cuevana 3, PelisJuanita y LaMovie

Módulo propio (`lib/pelis.js`) porque estas webs no comparten motor con las
anteriores. Sirven **películas y series** (`supportsMovies: true`), así que el
adaptador del pipeline filtra por `kind` igual que DeTodoPelículas.

| Web | Cadena | Estado |
|---|---|---|
| **VerPelículasUltra** | `index.php?do=search&subaction=search&story=` → ficha `/<categoria>/<id>-<slug>.html` → botones `data-src` (o `data-u` en Base64) que el JS del sitio convierte en `<iframe>` | ✅ películas. HLS verificado: *Venom: El Último Baile* → 4 streams 720p (iplayerhls) + CDN de waaw |
| **Cuevana 3** | `/explorar?s=` → `/pelicula/<slug>` · `/serie/<slug>` → `/serie/<slug>/temporada-N` → `episodio-SxE` → `li[data-server="…/?token="]` | ✅ películas y series. El player va **cifrado**: la página del token trae `servers` y `key`; el embed es `servers[token[0]] + XOR(atob(token.slice(1)), key)`. Verificado: *Venom: El último baile* → 5 HLS 720p y *La casa del dragón* T3E1 → 4 HLS 720p |
| **PelisJuanita** | `/api/rest/v1/search?q=` → `/content/<movie\|series>/<slug>` → `/episodes?item_id=` → `videoapp.mov/e/…` → iframe `vimeos.net` con el master en el HTML | ✅ película y serie (*WandaVision* T1E1 → Vimeos 720p) |
| **LaMovie** | `/wp-api/v1/search?q=` → `/wp-api/v1/player?postId=<_id>` → embed Vimeos (el parámetro es **`postId`**, no `_id`) | ✅ película (*Animales*, 2026 → Vimeos 720p). Su buscador no devuelve series |

### Embed69 (`e69`) · proveedor directo por ID de IMDb

Es la única fuente que **no busca por título**: `lib/embed69.js` construye la
ruta con el `tt…` que Stremio ya envió (`tt6751668` para películas,
`tt13433812-1x03` para T1E3) y pide `/video/<slug>` (que redirige a `/f/`) con
`/f/<slug>` como respaldo. El pipeline la lanza **en paralelo** a las búsquedas
mediante el hook `resolveById`, así que sus streams se suman a los de las demás
webs; en `/debug` aparece con `direct: true` y `query: "imdb:tt…"`.

La página puede traer tres formatos, y el módulo acepta todos:

| Layout | Cómo se extrae |
|---|---|
| `/f/` con puzzle PoW | `POW_CHALLENGE` / `POW_DIFFICULTY` / `POW_SALT`; se fuerza el nonce hasta que `SHA256(challenge+nonce)` empieza con `difficulty` ceros, la clave AES es `SHA256(challenge+nonce+salt)` y cada `link` se descifra como `base64(IV[16] + AES-256-CBC)`. Sin dependencias: usa `node:crypto` |
| `/f/` con `link` tipo JWT | payload `base64url` con `{link: "https://…"}` |
| `/video/` plano | pestañas `data-lang` (`LAT`/`ESP`/`SUB`) + `playServerVast('<embed>')` |

Se descartan las opciones de descarga, los embeds se agrupan por idioma
(Latino → Castellano → Sub Español) y se resuelven con `resolveEmbedList` igual
que el resto de fuentes. El proveedor se puede apagar con `ADDON_SOURCES` y su
dominio se cambia con `EMBED69_BASE`. No se ejecuta JavaScript del sitio.

### CineHax (`chx`) · proveedor directo por ID de TMDB

El catálogo está indexado por TMDB, así que `lib/cinehax.js` no busca por
título cuando Cinemeta aporta `tmdbId`:

```
película  /watch/?type=movie&id=496243              -> /pelicula/496243-parasitos/
episodio  /watch/?type=tv&id=117376&season=1&episode=3
                                                    -> /serie/117376-vincenzo/temporada-1/episodio-3/
```

La ficha trae seis botones `data-url` (UNLIMPLAY, MOVIEMASTER, VIDEOAPI,
TUKIPLAY, FACILITOPLAY y el enlace a la propia ficha, que se descarta). Como
respaldo se construyen también `videoapp.mov`, `videoapi.la` y
`api.moviemaster.lat` a partir del mismo ID, por si el markup cambia. Todos los
embeds pasan por `resolveEmbedList`; los que llegan a `vimeos.net` /
`vimeos.zip` terminan en un master `.m3u8`. En `/debug` aparece como
`direct: true` con `query: "tmdb:<id>"`.

Si Cinemeta no da `tmdbId`, se usa `/buscar/?q=` y se elige la ficha por
título. El buscador AJAX `tmdb_live_search` de versiones anteriores ya no
responde (404). Dominio configurable con `CINEHAX_BASE`.

Verificado en vivo (2026-11-01): *Parásitos* → 2 HLS 720p, *Vincenzo* T1E3 →
1 HLS, *Lupin* T1E1 → 3 HLS, *Breaking Bad* T1E1 → 2 HLS e *IT: Derry*
T1E1 → 3 HLS. La cobertura de episodios es irregular: algunos servidores
devuelven «no disponible» y se descartan solos. Algunos hosts (unlimplay,
facilitoplay) bloquean las IP de datacenter con 403.

### FacilitoPlay (`fpy`) · reproductor embebido, sin HLS

> **Activa por defecto desde v3.10.0, pero sin iframe en Stremio.** Hydra no
> envía reproductores embebidos al player, así que FacilitoPlay se consulta
> igual que las demás fuentes y el pipeline cambia su `kind: 'iframe'` por
> `kind: 'external'`: `addon.js` emite un `externalUrl` con `external: true`
> que se abre en una pestaña del navegador. No hay HLS, no hay petición al
> reproductor y no hay iframe en la lista de Stremio. `HYDRA_EMBEDS=1` sigue
> permitiendo volver al `kind: 'iframe'` solo para depurar.

Documentación oficial: <https://facilitoplay.com/#endpoints>. FacilitoPlay
dice explícitamente que «no tiene enlaces directos» y solo ofrece un iframe
por ID de TMDB (FreePelis tampoco publica HLS, pero sí un MP4 de muestra):

```
película  /e/pelicula/{tmdb_id}
serie     /e/serie/{tmdb_id}/{temporada}/{episodio}
anime     /e/anime/{tmdb_id}/{temporada}/{episodio}
```

`lib/facilitoplay.js` **no hace ninguna petición de red**: construye la URL con
el `tmdbId` que aporta Cinemeta y devuelve un descriptor con `externalUrl`. El
adaptador del pipeline lo convierte en `kind: 'external'` por defecto (o en
`kind: 'iframe'` con `HYDRA_EMBEDS=1`), `isPlayableResult()` lo acepta, lo
ordena detrás de los HLS y `addon.js` lo emite como `externalUrl` con
`external: true` (sin `url`, sin `proxyHeaders` y sin `filename`). En Stremio se
abre en el navegador; en `streamflex_v2.html` se muestra con la insignia
**EMBED** y, solo cuando el usuario pulsa, se inserta un iframe **visible**
dentro del reproductor.

Se respetan las condiciones de uso del proveedor: un solo iframe por página, sin
`sandbox`, sin `referrerpolicy=no-referrer`/`same-origin`, sin ocultarlo, sin
robots ni precarga de catálogo. La web filtra los `postMessage` por
`source: 'facilitoplay'` y por origen, y atiende los avisos `ready`,
`unavailable` y `error` (el resto de eventos documentados se ignoran sin romper
la página). Opciones documentadas configurables por entorno: `color`, `fondo` e
`imagen`.

> No hay sonda en vivo para `fpy` porque no hay `.m3u8` que medir: verificar el
> proveedor sería precargar su catálogo, justo lo que prohíbe su documentación.
> La cobertura se comprueba con tests unitarios (rutas, ausencia de red, pipeline
> y `externalUrl`) y con el harness JSDOM de la web.

### FreePelis (`fpl`) · MP4 directos + enlace externo, sin HLS

Sitio: <https://freepelis.com> (clon de Pelisplus). El buscador `/?s=` devuelve
tarjetas con `/pelicula/<slug>_<id>/` y `/serie/<slug>_U<id>/`; las series
llevan el ID de TMDB en la URL (`U1396` = *Breaking Bad*) y los episodios se
construyen con `/temporada/<T>/capitulo/<E>/`.

**Verificado en vivo (2026-11-01):** la página `?vod=1080p` usa video.js con
`<source src="…mp4">` (normalmente `https://streamx.me/…/m3tr0g0ldw1n.mp4` o
`https://freepelis.com/videos/netflix.mp4`), un script de anuncios y un modal
de registro que pausa el vídeo a los 4-10 s. **No hay `.m3u8`, ni `data-url`,
ni iframes de servidores.** Stremio reproduce MP4 sin problema, así que el
proveedor entrega esas URL tal cual las publica el sitio.

`lib/freepelis.js` hace tres cosas:

1. **Emite los MP4 como `kind: 'video'`**: enlace directo (`url`) reproducible
   en Stremio y en `<video>` de la web. Los tres `<source>` suelen apuntar al
   mismo archivo con etiquetas 480p/720p/1080p, así que se deduplica por URL y
   se conserva la mejor calidad. `addon.js` los sirve **sin proxy** y con
   `notWebReady: false` (el reproductor nativo no necesita el proxy de HLS).
   En `streamflex_v2.html` se etiquetan con la insignia **MP4**.
2. Parsea también `player.src`, iframes y `data-url`, y resuelve embeds con
   `resolveEmbedList`: si el sitio publica `.m3u8` algún día, funcionará sin
   tocar el pipeline. Cualquier enlace directo (`.mp4`, `.mkv`, `.webm`…) de
   cualquier fuente pasa el filtro del pipeline y se marca como `kind: 'video'`.
3. Añade un `kind: 'external'` con `externalUrl` a la ficha como respaldo.
   En Stremio se abre en el navegador; en la web se muestra como **EXTERNO** y
   abre una pestaña nueva. Va al final de la lista y no frena la búsqueda de
   HLS en las demás fuentes.

> **Aviso:** los MP4 actuales parecen clips de muestra (nombres
> `m3tr0g0ldw1n.mp4` / `netflix.mp4`) y la propia web de FreePelis corta la
> reproducción con su modal de registro. La sonda hace un `HEAD` para mostrar
> el tamaño real. El addon entrega la URL sin modificarla, no crea cuentas, no
> intenta saltar ese muro y no recorre el catálogo.

Variables: `FREEPELIS_BASE` (dominio), `FREEPELIS_MP4=0` (apaga los MP4),
`FREEPELIS_EXTERNAL=0` (apaga solo el enlace externo) y `ADDON_SOURCES` sin
`fpl` (quita la fuente entera). Sonda: `npm run probe:freepelis`. Resultado
esperado hoy: **0 HLS + MP4 directos + enlaces externos**.

### Mundo Donghua (`mdh`) · donghua en español

`lib/mundodonghua.js`. Series, películas, OVAs y especiales de animación china
subtitulada al español.

- El buscador del sitio **ignora el texto** (`/busquedas/?donghua=<q>` devuelve
  el catálogo entero, ~648 fichas y ~550 KB). Se descarga una vez (caché de
  15 min) y se filtra en memoria por tokens del título: sale más barato que
  tres búsquedas y acierta con los títulos que el buscador no encuentra.
- La ficha `/donghua/<slug>` lista los capítulos en
  `li.md-episode-item[data-ep]` (`/ver/<slug>/<n>`). Si el capítulo pedido aún
  no está pintado, se compone por URL (es determinista).
- Los reproductores vienen en **bloques empaquetados** (packer de Dean
  Edwards): cada pestaña `button#<nombre>_tab` inyecta un `<iframe>`. Se
  desempacan con `unpackAll()` y se saca el `src` **sin ejecutar nada**, y se
  ignoran los anuncios. Los hosts son de la familia StreamWish y VOE, que
  `resolvers.js` convierte en `.m3u8`. El reproductor por defecto del sitio
  ("Asura") es un player propio sin URL: no aparece.

### PelisPedia (`ppd`) · películas y series en español

`lib/pelispedia.js`. WordPress con tema propio; opciones en **latino**,
**castellano** y **VOSE**.

- Buscador `/?s=<título>`: `<article>` con `a.lnk-blk` a `/pelicula/<slug>/` o
  `/serie/<slug>/`. El título viene de `.entry-title` (y se limpia el
  "Temporadas Completas en HD" del `og:title`).
- La ficha de serie lista los capítulos como
  `/capitulo/<slug>-temporada-<S>-capitulo-<E>/` (también se acepta el formato
  antiguo `/temporada/<S>/capitulo/<E>/` y el AJAX `action_select_season` del
  tema). En películas se abre la ficha directamente.
- Reproductores: cada pestaña `OPCIÓN N -Latino/Castellano/VOSE` inyecta un
  `<iframe>` de la familia **`trembed`**. El resolver sigue el wrapper, entra en
  el iframe de **`fastream.to`**, desempaca su bloque y saca el `file:"…m3u8"`
  (con `Referer` de `fastream.to`). El idioma de la pestaña se conserva en el
  stream (`Latino`/`Castellano`/`Sub Español`).
- Los botones de descarga (`?trdownload=` → `pastea.me` → 1fichier/Uptobox) se
  ignoran: no son reproducibles.

### AnimeD23 (`ad23`) · anime sub/lat/cast

`lib/animed23.js`. WordPress con tema "D23": series, películas y OVAs.

- Buscador `/?s=<título>` (se corta el bloque de recomendaciones "Quizás te
  interese"). La ficha `/anime/<slug>/` enlaza los capítulos
  `/capitulo/<slug>-ep-<n>/` (también `-episodio-<n>` y `-<S>x<E>`).
- El capítulo no publica HLS: enlaza al **contenedor** del reproductor
  (`animed23.online/container.php?id=D23-…`). Ese contenedor pregunta el idioma
  (**SUB/LAT/CAST**) y después lista un servidor de vídeo por calidad. El
  servidor real es **Byse** (`bysesukior.com/d/<id>`), cuya API entrega HLS y
  `lib/resolvers.js` ya resuelve (acepta `/e/`, `/d/` y `/v/`).
- MEGA, Gofile y Fireload aparecen en la misma página, pero son **descargas**
  (Fireload responde "File is not publicly available"): se descartan aunque la
  URL acabe en `.mp4`.
- Las películas y OVAs son fichas con un solo capítulo, así que el adaptador del
  pipeline usa el primer capítulo cuando Stremio pide una película.

### Sondas en vivo de las fuentes nuevas

```bash
npm run probe:nuevas              # las tres
npm run probe:mundodonghua        # solo Mundo Donghua
npm run probe:pelispedia          # solo PelisPedia
npm run probe:animed23            # solo AnimeD23
```

Cada sonda hace lo mismo que el addon (búsqueda → ficha → episodio →
reproductores) e imprime el diagnóstico de cada paso. **0 enlaces no es un
fallo del addon**: puede ser el sitio caído, un reto de Cloudflare desde esa IP
o un cambio de HTML; el diagnóstico dice en qué paso se quedó.

### Extractor compartido de HLS y MP4 (`lib/directMedia.js`)

Las tres fuentes nuevas esconden el vídeo de forma distinta. En vez de un regex
por web, `directMedia.js` escanea **todas las capas** del HTML/JS:

```
HTML → entidades/escapes JS → %XX / concatenaciones / cadenas invertidas
     → packer (Dean Edwards) → atob/Base64 (2 pasadas) → URLs
```

- `collectMedia()` encuentra `.m3u8` y `.mp4/.m4v/.mkv/.webm/.mov` en
  `<source>`, `file:`, `sources[]`, `data-player-url`, `<a href>` y cadenas
  sueltas; resuelve relativas, deduce la calidad (`1080p`, `720p`…) y descarta
  anuncios, imágenes y hosts de descarga (MEGA, Gofile, Fireload, 1fichier…).
- También reconoce **HLS camuflado** (`?format=m3u8`, `?type=hls`, Azure
  `manifest(format=m3u8-aapl)`) y descarta fragmentos sueltos como
  `"master.m3u8"`. `findConfigUrls()` descubre iframes, `fetch(...)`,
  `location.href`, meta-refresh y rutas `api|config|source|hls|prorcp`.
- `collectEmbedUrls()` + `resolveEmbeds()` siguen los iframes con
  `resolvers.js` (Filemoon, StreamWish, VOE, Byse, fastream…).
- `mediaResult()` emite HLS sin `kind` (para que `addon.js` aplique
  `proxyHeaders`) y archivos directos con `kind: 'video'` (player nativo, sin
  proxy). `extractFromHtml()` añade `.diag` y, con `deep: 1`, abre hasta 4
  páginas de reproductor para leer MP4 que el resolver HLS descarta.

Los tres módulos (`mundodonghua.js`, `pelispedia.js`, `animed23.js`) llaman a
este extractor en su ficha/capítulo/contenedor y deduplican por URL, así que el
pipeline de Stremio también se beneficia. La fachada `lib/extractor.js` lo
expone por URL, sin pasar por IMDb:

```bash
npm run extract -- "https://www.mundodonghua.com/ver/renegade-immortal/164"
npm run extract -- "https://pelispedia.is/pelicula/matrix/" --format mp4 --json
npm run extract -- --provider ad23 --query "black clover" --episode 12
npm run extract -- "https://animed23.online/container.php?id=D23-…&lang=SUB"
npm run extract -- "https://vimeus.com/e/movie?tmdb=550&view_key=…" --reveal
```

Rutas del addon:

| Ruta | Resultado |
|---|---|
| `GET /extract?url=…` | `{ ok, hls[], mp4[], streams[], requested, diag }` |
| `GET /extract?url=…&format=hls` | solo manifiestos `.m3u8` en `streams[]` |
| `GET /extract?url=…&format=mp4&deep=0` | solo archivos directos, sin abrir iframes |
| `GET /extract?url=…&deepBudget=6&timeout=12000` | acota el deep scan del scraper de embeds |
| `GET /extract?url=…&reveal=1` | añade `provider`, `source`, `server`, `headers` y el diagnóstico interno |
| `GET /extractor` | UI para pegar la URL, copiar o abrir cada enlace |

Por defecto `/extract` es de **marca neutra**: no devuelve nombres de fuentes,
ni `Referer` de las webs de origen, ni el diagnóstico del proveedor. Solo
acepta URLs HTTP(S) públicas (anti-SSRF). Un `.m3u8`/`.mp4` pegado directamente
se devuelve sin hacer ninguna petición.

### Scraper de reproductores embebidos (v3.9.0, activo por defecto en v3.10.0)

Se abrieron las cinco webs reales y su documentación antes de tocar código:

| Proveedor | Evidencia | Decisión |
|---|---|---|
| **Vimeus** | `/e/movie?tmdb=…&view_key=…` y `/e/serie?tmdb=…&se=…&ep=…`; `referrerpolicy="origin"`, dominios rotatorios, `view_key` por dominio; términos: no ingeniería inversa ni scraping agresivo | Scraper **por título, activo por defecto**, sin crawls; `view_key` siempre redactado |
| **TukiPlay** | `/embed/movie/{tmdb\|imdb}`, `/embed/tv/{id}/{T}/{E}`, alias `/movie/…`, selector de servidores, `/api/v1/resolve` con `api_key_not_configured` | Deep scan del embed; si no hay HLS se conserva el iframe |
| **VideoAPI** | `/e/movie\|tv\|anime\|wwe/…`, `/api/v1/public/embed`, `/api/v1/public/validate-embed`; valida `Origin`/`Referer`, exige `referrerpolicy="origin"` | Normaliza el generador y envía cabeceras de iframe/API |
| **TONPlayer** | `/play/movie/{id}`, `/play/tv/{id}[/{T}/{E}]`; «convierte iframes a HLS cuando puede», sin API key | Deep scan del player y sus endpoints de configuración |
| **FacilitoPlay** | `/e/pelicula\|serie\|anime/…`; «no tiene enlaces directos», prohíbe robots, precarga, `sandbox` y ocultar el iframe | **Sin red nueva**: activa como `externalUrl`, sin HLS y sin iframe por defecto |

`lib/embedScraper.js` es **estático**: no ejecuta el JavaScript del player.
Abre una única URL de embed por título con `Sec-Fetch-Dest: iframe`,
`Referer` y `Origin` correctos, escanea las capas de `directMedia.js` y sigue
hasta **6** iframes/endpoints (`fetch(...)`, `location.href`, meta-refresh,
`api|config|source|hls|prorcp`). Verifica que lo encontrado sea HLS/MP4, aplica
el `Referer`/`Origin` de la página donde apareció el manifiesto, deduplica y
cachea 5 minutos. `lib/safeUrl.js` bloquea SSRF y `redactSecrets()` oculta
`view_key`, `api_key`, tokens y `Bearer`.

- En el pipeline está **activo por defecto** desde v3.10.0: los cuatro players
  entran aunque `HYDRA_EMBEDS=0`, porque ya pueden devolver un stream
  reproducible. `HYDRA_SCRAPE_EMBEDS=0` lo apaga (quedan 27 fuentes); si el
  scraper falla, el iframe sigue siendo el plan B visible solo con
  `HYDRA_EMBEDS=1`. FacilitoPlay entra siempre como enlace externo.
- En `/extract`, `/extractor` y el CLI el scraper se usa **siempre** al pegar
  una URL de esos hosts. FacilitoPlay devuelve el motivo documentado sin
  hacer ninguna petición.
- Orígenes configurables: `VIMEUS_ORIGIN`, `VIMEUS_REFERER`,
  `VIMEUS_VIEW_KEY`/`VIEW_KEY`, `TUKIPLAY_BASE`, `VIDEOAPI_BASE`,
  `TONPLAYER_BASE`, `FACILITOPLAY_BASE`.
- No hay rastreo de catálogos ni ingeniería inversa agresiva: una petición por
  título, presupuesto acotado, caché y fallback conservador.

### Webs evaluadas y descartadas

**CompucaliTV** (`compucalitv.lol`) se evaluó y **no se registró**: es una web de
**descargas**, no de streaming. Sus fichas solo tienen «Área de descargas»
(enlaces `link.compucalitv.lol/u/…` que hoy acaban en una página intermedia
vacía) y sus modales `ps_player` se rellenan por JavaScript sin ninguna URL de
reproductor en el HTML. Sin player no hay enlace que emitir; los MP4 solo se
aceptan cuando vienen marcados desde FreePelis.

### Estado y notas

- **DoramasFlix (`.co`)** ✅ funciona: los embeds van por `embedshortener.co`,
  que lleva la URL real dentro de un JWT base64; se desenvuelve y se resuelve el
  host final (normalmente **ok.ru**, que sí entrega `.m3u8`).
- **DoramasFlix.in** y **Doramasia** ⚠️ registradas y funcionando en búsqueda,
  ficha y mapa de episodios, pero su build nueva de Next.js (Turbopack) **carga
  los reproductores por JavaScript**: el HTML de 595 KB no trae ningún embed.
  El addon lo intenta todo (API relativa `/api/…`, `__NEXT_DATA__`, iframes) y
  las usará en cuanto el servidor vuelva a renderizar los players; hoy
  devuelven 0 streams y `/debug` lo dice explícitamente.
- **TuDorama** ⚠️ búsqueda, ficha (`/serie/…`) y episodios (`/ver/<slug>-s1x3/`)
  funcionan (20 capítulos detectados). La página solo expone los enlaces de
  *Descargas* (`cdn.tudorama.com/esp/download-N.php?id=…`), que sirven una
  página intermedia sin el reproductor: el addon la sigue y busca dentro
  (iframes, JSON, hosts conocidos) pero hoy no hay `.m3u8`.
- **DoramaExpress** ⚠️ búsqueda `/?s=` → ficha `/serie/<slug>/` (declara
  “Temporadas N / Episodios M” y, si el listado no está en el HTML, el addon
  genera `1x01…1xN` con `/episodio/<slug>-<S>x<E>/`) → el capítulo monta sus
  players con JavaScript tras un temporizador de 60 s y ofrece servidores
  propios (“Abyss”, “Dual Latino”), así que hoy devuelve 0 embeds. El mapeo de
  temporada/episodio sí funciona, que es lo que faltaba para tenerla como
  fuente propia. Su buscador mezcla los resultados con los widgets de
  "Series Destacadas"/"Lo más visto" (el addon corta ahí) y el nombre de la
  serie suele estar en el `title` del enlace o el `alt` del póster, no en el
  texto del ancla. Además, su WAF devuelve **503 a la IP de BeamUp** (el sitio
  sí responde a un navegador normal): cuando eso pasa, el addon reintenta la
  página por un lector público (`r.jina.ai` y compañía) y recuerda el host
  durante 10 min. Si el lector tampoco responde, `/debug` muestra el código
  HTTP y un trozo del cuerpo del error.
- **DoramasFlix.beer** ⚠️ es otro sitio (WordPress) con catálogo propio, mucho
  más centrado en estrenos 2026 (`tigers-sniff-the-rose-2026`); el slug del
  episodio no lleva el año. Búsqueda `/?s=` operativa, pero su índice no
  devuelve los títulos clásicos.
- **DeTodoPelículas** ⚠️ WordPress + tema **Dooplay** con una app propia
  (`wp-json/dtp/app/v1`, firmada con HMAC; el addon no la usa). Rutas:
  búsqueda `/?s=`, ficha `/pelicula/<slug>/` o `/serie/<slug>/` (temporadas con
  `?ep_season=N`) y episodios `/episodio/<slug>/`, **cuyo slug no lleva SxE**:
  se saca del “numerando” (`1×3`) del listado de la ficha. Los reproductores
  vienen del tema (`li.dooplay_player_option` con `data-post`/`data-nume`/
  `data-type`) y el embed se pide a
  `GET /wp-json/dooplayer/v2/<post>/<type>/<nume>` (con caída a
  `POST /wp-admin/admin-ajax.php` + `doo_player_ajax`), así que **no hace falta
  firma**. ⚠️ El sitio está detrás de **Cloudflare con *managed challenge***:
  comprobado desde GitHub Actions, **todas** las rutas (incluido `/wp-json/`)
  devuelven `403 Just a moment…` a IPs de datacenter. Desde IP residencial (o
  con un reader/proxy que resuelva el reto) funciona; desde el hosting el
  addon devuelve 0 streams y `/debug` lo explica (`challenge: true`) en vez de
  decir “sin coincidencias”. Como los lectores públicos tampoco pasan el reto,
  la fuente falla rápido (no insiste con `r.jina.ai`) y un cortacircuitos de
  10 min (`DTP_BREAKER_MS`) evita repetir timeouts ya conocidos; con
  `DTP_READERS=1` se fuerza el camino con lectores. Si `GET /pelicula/…` sí
  responde pero el episodio acaba **redirigido a la ficha de la serie**, se
  anota en `/debug` y, cuando la redirección cae en **otra temporada**, se
  devuelve vacío a propósito para no entregar el episodio equivocado.
- **DoramasYT**: ver abajo.
- Los `.m3u8` de ok.ru llevan `srcIp=<ip del servidor>`: si la reproducción
  falla en tu red, es por eso (no es un fallo del addon).

Usa `/debug/<id>` para ver el detalle de cada embed si algo deja de funcionar.

## DoramasYT: qué pasa y qué se puede hacer

**Diagnóstico.** DoramasYT se navega bien desde el hosting (búsqueda, ficha y
lista de capítulos funcionan), pero los reproductores
(filemoon.sx, luluvdo.com, voe.sx, playerwish.com…) responden con páginas de
1–2 KB que son el desafío de Cloudflare para IPs de datacenter, y Listeamed
devuelve 429/401. Sin HTML real no hay `.m3u8` que extraer: no es un bug del
parser, es el borde de Cloudflare.

**Qué hace el addon ahora:**

1. **Lista negra por host** (`lib/blocklist.js`): al detectar un desafío, un
   403, 401 o 429, el host se aparca 20 minutos y el pipeline deja de
   intentarlo. Evita gastar el presupuesto de 40 s en hosts que no van a
   responder y el motivo aparece en `/debug` y en `/health` (`blocked`).
2. **Plan B de descargas**: si los players no dan nada, se prueban los enlaces
   de la sección *Descargas* del episodio (`filemoon.sx/d/…`, `mixdrop.is/e/…`),
   que a veces sirven el HLS cuando el embed está limitado.
3. **Proxy opcional**: `PROXY_TEMPLATE` enruta todas las peticiones por un
   proxy o un servicio de scraping (IP residencial / rotativa):

   ```bash
   # El {url} se sustituye por la URL codificada
   PROXY_TEMPLATE='https://mi-proxy.example/?url={url}' npm start
   ```

   Con IP residencial, Cloudflare deja de desafiar y DoramasYT vuelve a
   entregar HLS sin tocar código.

**Qué NO se puede hacer desde el addon:** resolver el desafío de Cloudflare
por software (requiere navegador real o servicio de terceros) ni saltarse el
bloqueo cambiando de región del hosting: BeamUp/Render son datacenter igual.
La vía real es el proxy o self-hosting en una IP doméstica.

**Si prefieres no gastar tiempo en DoramasYT**, desactívala y quédate con las
que sí responden desde el hosting:

```bash
ADDON_SOURCES=dyt,dfx-dfx,dfx-dfi,dfx-dsa,wp-tdr,wp-dex,wp-dfb,dtp,dr-prs,dr-lat,an-lat,an-aj,an-ia,mdh,ppd,ad23,ct-lc,ct-dm   # todas
ADDON_SOURCES=dfx-dfx,dfx-dfi,dfx-dsa,wp-tdr,wp-dex,wp-dfb,dtp      # sin DoramasYT
ADDON_SOURCES=an-lat,an-aj,an-ia,an-yt                            # solo anime
ADDON_SOURCES=dtp,pv-vpu,pv-cv3,pv-pj,pv-lm                         # solo cine en español
PELIS_SITES=pv-vpu,pv-cv3,pv-pj,pv-lm                               # cine en español explícito
ADDON_SOURCES=dyt,ct-lc,ct-dm                                      # solo caricaturas
ADDON_SOURCES=dyt,dfx-dfx,dtp                                       # solo tres fuentes
ADDON_SOURCES=mdh                                                     # solo Mundo Donghua
ADDON_SOURCES=ppd                                                     # solo PelisPedia
ADDON_SOURCES=ad23                                                    # solo AnimeD23
ADDON_SOURCES=e69                                                     # solo Embed69 (útil para probar)
ADDON_SOURCES=chx                                                     # solo CineHax
ADDON_SOURCES=fpy                                                     # solo FacilitoPlay (embed)
ADDON_SOURCES=fpl                                                     # solo FreePelis (enlace externo)
```

## Variables de entorno

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | `7000` (`5000` en BeamUp) | puerto HTTP |
| `PUBLIC_BASE_URL` | vacío | URL pública completa para la landing (`https://…`). Tiene prioridad sobre las cabeceras del proxy |
| `BEAMUP_PUBLIC_SUFFIX` | `baby-beamup.club` | sufijo para reconstruir el dominio público cuando BeamUp solo entrega el nombre interno en `x-forwarded-host` |
| `HYDRA_EMBEDS` | `0` | Solo depuración: `1` vuelve a emitir `kind: 'iframe'` en vez del enlace externo de FacilitoPlay. Apagado, la lista lleva HLS, archivos directos y enlaces externos, nunca iframes |
| `HYDRA_SCRAPE_EMBEDS` | **`1`** | Scraper HLS/MP4 de Vimeus, TukiPlay, VideoAPI y TONPlayer **por título/ID**, activo por defecto. `0` lo apaga y deja la búsqueda en 27 fuentes. Acotado, con caché, anti-SSRF y fallback al iframe. `/health` publica `sources: 31`, `availableSources: 31`, `activeSources: 31` (o `27` con el scraper apagado) |
| `ADDON_SOURCES` | **31 documentadas** | Filtro explícito opcional. Sin definir se usan las 31: `dyt,dfx-dfx,dfx-dfi,dfx-dsa,wp-tdr,wp-dex,wp-dfb,dtp,dr-prs,dr-lat,an-lat,an-aj,an-ia,an-yt,mdh,ppd,ad23,ct-lc,ct-dm,pv-vpu,pv-cv3,pv-pj,pv-lm,e69,chx,fpy,fpl,tuk,vap,vim,ton` |
| `MUNDODONGHUA_BASE` | `https://www.mundodonghua.com` | dominio de Mundo Donghua |
| `PELISPEDIA_BASE` | `https://pelispedia.is` | dominio de PelisPedia |
| `ANIMED23_BASE` | `https://animed23.com` | dominio del catálogo de AnimeD23 |
| `ANIMED23_PLAYER` | `https://animed23.online` | dominio del contenedor/reproductor de AnimeD23 |
| `EMBED69_BASE` | `https://embed69.org` | dominio de Embed69 (por si cambia de espejo) |
| `CINEHAX_BASE` | `https://cinehax.com` | dominio de CineHax (por si cambia de espejo) |
| `FACILITOPLAY_BASE` | `https://facilitoplay.com` | dominio del reproductor embebido |
| `FACILITOPLAY_COLOR` / `FACILITOPLAY_FONDO` | vacío | color de acento y fondo (hex, con o sin `#`) |
| `FACILITOPLAY_IMAGEN` | vacío | `0`/`1` para ocultar o mostrar la carátula en el player |
| `VIMEUS_ORIGIN` | `https://vimeus.com` | origen del player Vimeus (rotación de dominios) |
| `VIMEUS_REFERER` | `<origen>/` | `Referer`/`Origin` autorizado del iframe |
| `VIMEUS_VIEW_KEY` / `VIEW_KEY` | valor del proyecto | `view_key` público del embed; NO es la API key de cuenta y se redacta en logs |
| `TUKIPLAY_BASE` | `https://tukiplay.com` | dominio de TukiPlay |
| `VIDEOAPI_BASE` | `https://videoapi.la` | dominio de VideoAPI |
| `TONPLAYER_BASE` | `https://player.tonplayer.space` | dominio del player de TONPlayer |
| `HYDRA_PROXY_URL` | **`proxy.config.json` del repo** | Sobrescribe la config por defecto: `http://USUARIO:PASSWORD@host:6969` o `socks5://USUARIO:PASSWORD@host:9696`. `/health` y logs SIEMPRE redactan `***:***` |
| `HYDRA_PROXY_SCHEME` | `defaultScheme` del JSON | `http` (6969) o `socks5` (9696) para la config del repo |
| `HYDRA_PROXY_PORT` | el del esquema elegido | fuerza otro puerto sin editar el JSON |
| `HYDRA_PROXY_DISABLE` | `0` | `1` desactiva el proxy aunque exista config o `HYDRA_PROXY_URL` |
| `HYDRA_PROXY_NO_CONFIG` | `0` | `1` ignora `proxy.config.json` (útil en tests o si se borra el archivo) |
| `HYDRA_PROXY_USE_ENV` | `0` | `1` acepta también `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` del entorno |
| `NO_PROXY` / `HYDRA_PROXY_NO_PROXY` | `localhost,127.0.0.1,::1` | hosts que NO salen por el proxy (admite puertos y `*.dominio`) |
| `HYDRA_PROXY_TIMEOUT` | `10000` | ms para conectar con el proxy SOCKS |
| `HYDRA_RELAY` | **`1`** | `0` desactiva el relay y vuelve a `proxyHeaders` en los HLS |
| `HYDRA_RELAY_VIDEO` | `0` | `1` también retransmite MP4/MKV/WebM; por defecto los abre el reproductor nativo de Stremio |
| `HYDRA_RELAY_SECRET` | aleatorio por proceso | secreto HMAC compartido; fijarlo mantiene válidos los tokens tras reiniciar |
| `HYDRA_RELAY_TTL` | `21600000` | ms de validez del token (6 h) |
| `HYDRA_RELAY_TIMEOUT` | `20000` | ms por petición al origen |
| `FREEPELIS_BASE` | `https://freepelis.com` | dominio del catálogo de FreePelis |
| `FREEPELIS_EXTERNAL` | `1` | `0` deja de emitir el enlace "Abrir en FreePelis" (mantiene MP4 y HLS) |
| `FREEPELIS_MP4` | `1` | `0` deja de emitir los MP4 directos (mantiene HLS y el enlace externo) |
| `HYDRA_DEBUG_REVEAL` | `0` | `1` muestra los nombres de las fuentes en `/debug` (por defecto están ocultos); también `/debug/<id>?reveal=1` |
| `DFX_MIRRORS` | `dfx,dfi,dsa` | espejos de la familia DoramasFlix/Doramasia |
| `WP_SITES` | `tdr,dex,dfb` | sitios WordPress (TuDorama, DoramaExpress, DoramasFlix.beer) |
| `DTP_BASE` | `https://detodopeliculas.nu` | dominio de DeTodoPelículas (por si cambia) |
| `DTP_COOKIE` | vacío | cookie `cf_clearance` (residencial) para pasar el reto de Cloudflare |
| `DTP_UA` | vacío | User-Agent que acompaña a esa cookie (debe ser el mismo del navegador) |
| `DTP_BREAKER_MS` | `600000` | cuánto se deja de intentar DeTodoPelículas tras un bloqueo |
| `DTP_READERS` | `0` | `1` fuerza el camino con lectores públicos (solo sirve con uno que resuelva Cloudflare) |
| `ANIME_SITES` | `lat,aj,ia` | webs de anime activas (Latanime, AnimeJara, InfinityAnime) |
| `LATANIME_BASE` | `https://latanime.org` | dominio de Latanime (por si cambia) |
| `ANIMEJARA_BASE` | `https://animejara.com` | dominio de AnimeJara |
| `INFINITYANIME_BASE` | `https://infinityanime.net` | dominio de InfinityAnime |
| `ANIME_UA` / `ANIME_COOKIE` | vacío | UA y cookie (`cf_clearance`) de un navegador ya validado en esos sitios |
| `ANIME_READERS` | `0` | `1` fuerza el camino con lectores públicos (no pasan el reto de Cloudflare) |
| `ANIME_BREAKER_MS` | `600000` | cuánto se deja en pausa un sitio de anime tras un 403 |
| `CARTOONS_SITES` | `lc,dm` | webs de animación activas (LACartoons, Danimados) |
| `LACARTOONS_BASE` | `https://www.lacartoons.com` | dominio de LACartoons (por si cambia) |
| `DANIMADOS_BASE` | `https://danimados.cc` | dominio de Danimados |
| `CARTOONS_UA` / `CARTOONS_COOKIE` | vacío | UA y cookie de un navegador ya validado en esos sitios |
| `CARTOONS_READERS` | `0` | `1` fuerza el camino con lectores públicos |
| `CARTOONS_BREAKER_MS` | `600000` | cuánto se deja en pausa un sitio tras un 403 |
| `CUBEEMBED_BASE` | `https://cubeembed.rpmvid.com` | player de LACartoons (por si cambia de dominio) |
| `CUBEEMBED_KEY` / `CUBEEMBED_IV` | clave/IV del player | solo hace falta si el sitio rota el cifrado |
| `PRINCESS_BASE` | `https://www.doramasprincess.com` | dominio de DoramasPrincess |
| `DORAMASLAT_BASE` | `https://doramaslat.com` | dominio de DoramasLat |
| `ANIMEYT_BASE` | `https://animeyt.cc` | dominio de AnimeYT |
| `PELIS_SITES` | `vpu,cv3,pj,lm` | webs en español activas (`vpu,cv3,pj,lm`, o `all`) |
| `VPU_BASE` | `https://verpeliculasultra.com` | dominio de VerPelículasUltra |
| `CUEVANA3_BASE` | `https://cuevana3c.pro` | dominio de Cuevana 3 |
| `PELISJUANITA_BASE` | `https://pelisjuanita.org` | dominio de PelisJuanita |
| `LAMOVIE_BASE` | `https://lamovie.org` | dominio de LaMovie |
| `PELIS_UA` / `PELIS_COOKIE` | vacío | UA y cookie (`cf_clearance`) de un navegador ya validado en esos sitios |
| `PELIS_READERS` | `0` | `1` fuerza el camino con lectores públicos en las cuatro webs |
| `PELIS_BREAKER_MS` | `600000` | cuánto se deja en pausa una web tras un fallo |
| `LATANIME_BUSCAR` | `0` | `1` usa `/buscar?q=` en Latanime (mejor búsqueda, pero su 403 aparca el host 20 min si Cloudflare te reta) |
| `LATANIME_PROXY` | `0` | `1` reintenta los embeds por el reproductor propio `/reproductor?url=` (una tanda extra de peticiones) |
| `PROXY_TEMPLATE` | vacío | proxy/scraper para las peticiones (`{url}`) |
| `PROXY_TEMPLATE_RAW` | `0` | no codificar la URL al pasarla al proxy |
| `WP_READER_FALLBACK` | `1` | si un sitio WP rechaza la IP del hosting, reintentar por un lector público |
| `READERS` | `r.jina.ai`, allorigins, codetabs | lectores de respaldo, en orden (`{url}` / `{urlenc}`) |
| `BLOCK_MS` | `1200000` | minutos (ms) que un host bloqueado queda aparcado |
| `VERIFY_HLS` | `1` | verificar que el `.m3u8` es un manifiesto real |
| `STREAM_BUDGET_MS` | `7000` | presupuesto de la **primera** respuesta. Stremio descarta las listas lentas: se contesta con lo que haya y el resto se resuelve en segundo plano |
| `STREAM_FULL_BUDGET_MS` | `45000` | presupuesto de la resolución de fondo que rellena la caché |
| `HYDRA_PREWARM` | `1` | `0` desactiva esa resolución de fondo |

## Problemas típicos en el despliegue

### BeamUp muestra "Host Error"

Esa página **no la sirve el addon**: es el proxy de BeamUp diciendo que el
contenedor no responde. Pasa en tres casos y en ninguno hay nada que arreglar
en el código:

| Causa | Cómo se reconoce | Qué hacer |
|---|---|---|
| La app está **suspendida** por inactividad (planes gratuitos) | la primera visita tarda ~30 s y luego ya carga | ping externo cada 5 min a `/health` (cron-job.org, UptimeRobot…) |
| El despliegue está **en curso** o ha fallado | `/health` sigue fallando minutos después | revisa los logs del deploy y vuelve a desplegar |
| El proceso **murió** (excepción, OOM) | `/health` responde tras reiniciarse solo, con `uptime` muy bajo | revisa los logs; el servidor ya captura `unhandledRejection`/`uncaughtException` para no caerse porque una fuente falle |

Mientras el host no responda, **Stremio tampoco puede pedir streams**: "no
aparece nada al elegir una película" es la consecuencia, no otra avería.

### El host está vivo pero Stremio no muestra enlaces

1. Abre `/diagnostico`: dice si el manifiesto es el correcto y cuánto tarda la
   lista. Si pasa de ~9 s, Stremio la descarta.
2. La primera petición de un título resuelve en vivo (hasta 7 s); la segunda,
   dentro de los 5 min de caché, es instantánea. Si el navegador ve enlaces y
   Stremio no, **reinstala el addon** con la URL del manifiesto
   (`stremio://…/manifest.json`): Stremio guarda la URL del momento de instalar.
3. `/debug/<imdb>` dice en qué paso se quedó (IMDb, búsqueda, reproductores).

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
- Logs: `beamup logs` · Variables secretas: `beamup secrets NOMBRE valor` · Borrar: `beamup delete`.
- Por defecto el addon **no envía iframes** pero **sí consulta las 31 fuentes**: los 4 players con scraper HLS y FacilitoPlay como enlace externo (`HYDRA_SCRAPE_EMBEDS=1` ya no hace falta, viene activo).
- Para volver al comportamiento conservador: `beamup secrets HYDRA_SCRAPE_EMBEDS 0` (27 fuentes) o `beamup secrets HYDRA_EMBEDS 1` (depuración con iframes).
- Si el datacenter de BeamUp recibe 403/503, **el proxy ya está configurado**: v3.10.1 lee usuario, contraseña, host y puertos de `stremio-kdramahls/proxy.config.json` (HTTP 6969 por defecto). No hace falta `beamup secrets`. Para SOCKS5: `beamup secrets HYDRA_PROXY_SCHEME socks5`; para sobrescribir todo: `beamup secrets HYDRA_PROXY_URL 'http://USUARIO:PASSWORD@host:6969'`; para apagarlo: `HYDRA_PROXY_DISABLE=1` o `HYDRA_PROXY_NO_CONFIG=1`. `/health` muestra `***:***`, nunca las credenciales. ⚠️ El JSON **sí está en el repo**: un push expone esos valores.
- **v3.11.0 · relay**: los HLS se sirven como `/relay.m3u8?t=…` (firmado), el addon reescribe variantes/segmentos/llaves para que vuelvan por él y usa el proxy con el `Referer`/`Origin` del origen. `HYDRA_RELAY=0` vuelve a `proxyHeaders`; `HYDRA_RELAY_VIDEO=1` también retransmite MP4; `HYDRA_RELAY_SECRET` conserva los tokens entre reinicios. `check:live` verifica que un token inválido recibe `400`.
- TONPlayer: integra los endpoints documentados `/play/movie/{id}` y `/play/tv/{id}/{season}/{episode}`; no requiere API key.
- Para Vimeus, configura en BeamUp el **view key** (no la API key de cuenta): `beamup secrets VIMEUS_VIEW_KEY '<tu-view-key>'`. El scraper lo redacta en logs y diagnóstico.
- Manifiesto para Stremio: `https://<id>-kdrama-hls.baby-beamup.club/manifest.json`.

**Enlaces de la landing:** BeamUp pone en `x-forwarded-host` el nombre interno
del contenedor (`<hash>-<proyecto>`), así que antes la página generaba un
`stremio://<hash>-<proyecto>/manifest.json` que no resuelve. `server.js` ahora
prefiere un host público, reconstruye el sufijo de BeamUp y permite fijar la URL
con `PUBLIC_BASE_URL`. La corrección entra en producción al desplegar (push a
`main` → workflow de BeamUp).

**Comprobar el despliegue en vivo:**

```bash
cd stremio-kdramahls
npm run check:live                         # usa la URL pública por defecto
BEAMUP_URL=https://otro-servidor npm run check:live
```

El script valida `/manifest.json`, `/health`, el enlace de instalación de la
landing, el rechazo de un token inválido en `/relay.m3u8`, la ausencia de
credenciales en claro y que `/stream/movie/tt6751668.json` y
`/stream/series/tt13433812:1:3.json` devuelvan streams HLS.

Para sondear un proveedor concreto contra su web real:

```bash
npm run probe:embed69   # Embed69: Parasite y Vincenzo T1E3, con diagnóstico
npm run probe:cinehax   # CineHax: película + 4 series, con diagnóstico
```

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
npm test    # 402 tests unitarios (parsers, IMDb, emparejamiento, pipeline, HLS, directMedia, extractor, scraper de embeds, proxy HTTP/SOCKS5, relay HLS/MP4, fpy, fpl, mdh, ppd, ad23, Hydra)
```

Estructura:

```
stremio-kdramahls/
├── addon.js            # manifiesto (solo stream) + handler de streams
├── server.js           # HTTP: addon, /relay, /debug, /health y página de instalación
├── proxy.config.json   # config real del proxy (repo, por petición del usuario; ⚠️ no commitear si es secreto)
├── lib/
│   ├── imdb.js           # ID de IMDb -> títulos (Cinemeta, IMDb, TMDB)
│   ├── match.js          # similitud de títulos + mapeo de temporada/episodio
│   ├── publicBase.js     # URL pública por petición (AsyncLocalStorage) para el relay
│   ├── mediaRelay.js     # relay HMAC de HLS/MP4: reescribe playlists, anti-SSRF, Range
│   ├── pipeline.js       # IMDb -> búsqueda -> ficha -> embeds -> HLS
│   ├── embed69.js        # proveedor directo por IMDb (PoW/AES, JWT, /video/)
│   ├── cinehax.js        # proveedor directo por TMDB (watch/ + data-url)
│   ├── facilitoplay.js   # reproductor embebido por TMDB (sin red, sin HLS)
│   ├── freepelis.js      # catálogo Pelisplus + enlace externo (sin HLS público)
│   ├── safeUrl.js        # anti-SSRF compartido (hosts públicos HTTP(S))
│   ├── proxy.js          # dispatcher global HTTP/SOCKS5 para BeamUp (credenciales redactadas)
│   ├── directMedia.js    # extractor HLS/MP4: %XX, packer, atob, HLS camuflado, config URLs
│   ├── embedScraper.js   # scraper estático (activo por defecto) de Vimeus/TukiPlay/VideoAPI/TONPlayer
│   ├── extractor.js      # fachada URL -> HLS/MP4 (mdh/ppd/ad23 + embeds)
│   ├── extractorPage.js  # UI pública de /extractor
│   ├── mundodonghua.js   # donghua: catálogo + capítulos empaquetados
│   ├── pelispedia.js     # películas/series: opciones trembed -> fastream
│   ├── animed23.js       # anime: contenedor SUB/LAT/CAST -> Byse
│   ├── doramasyt.js      # ficha, caplist, players, /reproductor
│   ├── doramasflix.js    # familia Next.js: .co / .in / Doramasia (espejos)
│   ├── wordpress.js      # adaptador WP: TuDorama, DoramaExpress y .beer
│   ├── detodopeliculas.js # Dooplay: series Y películas
│   ├── anime.js          # Latanime, AnimeJara e InfinityAnime
│   ├── cartoons.js       # LACartoons (+CubeEmbed) y Danimados
│   ├── blocklist.js      # hosts bloqueados (Cloudflare) con caducidad
│   ├── resolvers.js      # Filemoon, Vidhide, StreamWish, Lulu, Byse, genérico
│   ├── http.js           # fetch con cookies, redirects manuales, proxy, límites
│   ├── cache.js          # caché TTL en memoria
│   └── util.js           # URLs, filtro HLS/MP4, packer, concurrencia
├── scripts/
│   └── extract.js       # CLI: URL -> HLS/MP4 (o búsqueda por título)
├── test/
│   ├── proxy.test.js       # dispatcher HTTP/SOCKS5 local, redacción y config del repo
│   └── mediaRelay.test.js  # HMAC, anti-SSRF, reescritura, Range, token inválido
└── ...                 # resto de tests (node:test, sin red)
```

Variables de entorno:

| Variable | Defecto | Uso |
|---|---|---|
| `PORT` | `7000` | Puerto HTTP |
| `STREAM_BUDGET_MS` | `7000` | Presupuesto de la primera respuesta de streams |
| `STREAM_FULL_BUDGET_MS` | `45000` | Presupuesto de la resolución de fondo (rellena la caché) |
| `HYDRA_PREWARM` | `1` | `0` desactiva la resolución de fondo |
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
- **Familia DoramasFlix / Doramasia:** búsqueda por GraphQL (`searchAll`); si
  la API responde vacía o falla se usa el buscador del sitio → ficha según el
  espejo (`/doramas/…` o `/doramas-online/…`) → capítulo
  (`/capitulos/…` o `/episodios/…`, se prueban ambas) → iframes +
  `server.json.link` + wrappers `embedshortener` → resolver HLS.
- **TuDorama / DoramaExpress / DoramasFlix.beer:** búsqueda `/?s=` → ficha
  (`/serie/…` o `/series/…`) para sacar el mapa de episodios → página del
  capítulo → iframes, `data-*`, JSON embebido, enlaces a reproductores
  conocidos y endpoints de descarga → resolver HLS.
- **Filtro HLS:** verificación en cada resolver **y** en el handler de streams.
  Hosts solo-MP4 (MixDrop, StreamTape, Dood, OK.ru, etc.) se saltan sin descargar.
- **Caché:** títulos IMDb 2 h · búsquedas 10 min · fichas 30 min ·
  resultados con streams 10 min.
- **Tiempos:** título ~1-4 s (Cinemeta + TMDB); búsquedas en paralelo; la
  petición se corta a los `STREAM_BUDGET_MS` (7 s por defecto) y, si quedaron
  fuentes por responder, se completan en segundo plano para la siguiente
  apertura (la lista se cachea 5 min en el cliente).

## Alcance y honestidad

- El addon solo responde por IDs de IMDb y se anuncia **solo para series**
  (las webs de doramas indexan series). No crea catálogos ni fichas.
- El pipeline mantiene soporte de películas para diagnóstico (`?type=movie`),
  pero no se anuncia en el manifiesto.
- Los catálogos de las webs son de dramas asiáticos (K-dramas, C-dramas,
  J-dramas, lakorns). Si el título de IMDb no está en ninguna de las webs
  configuradas, no hay streams.
- DoramasFlix filtra resultados claramente no coreanos cuando el país es
  legible (si no se puede saber, se muestra).
- Los sitios cambian su HTML con frecuencia: si algo deja de resolver, revisa
  `/debug/…` y los logs y ajusta los selectores regex del scraper correspondiente.

## Aviso legal

Proyecto educativo y de uso personal. No aloja, copia ni distribuye ningún
contenido audiovisual: solo resuelve enlaces HLS públicos ya disponibles en
las webs de origen. Úsalo bajo tu responsabilidad y respeta los derechos de
los creadores apoyando las plataformas oficiales.

## Licencia

MIT
