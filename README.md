# StreamFlex Web V2 · addon **Hydra**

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


## Corrección de listas vacías en WuPlay / Nuvio (3.11.1)

Ambos clientes usan el protocolo de addons de Stremio; no hay adaptadores
específicos para ellos en este repositorio. Se corrigieron estos problemas
comprobables en el servidor:

- La resolución rápida de IMDb esperaba también alias de TMDB/IMDb (hasta
  8 segundos adicionales). Ahora usa el primer título válido de Cinemeta o
  IMDb Suggestion; el modo completo conserva los alias y episodios.
- Las búsquedas y extracciones tenían barreras `Promise.all`: una fuente lenta
  retenía las rápidas. Ahora cada fuente busca, extrae y publica por separado.
- Las esperas mínimas de proveedores podían sobrepasar el presupuesto del
  pipeline. Ahora se recoge lo disponible al alcanzar su deadline, sin sumar
  esperas posteriores. La normalización de IDs externos sigue teniendo su
  propio tiempo de metadatos.
- Una respuesta vacía no iniciaba la resolución de fondo. Ahora sí la inicia,
  sin duplicar trabajos de fondo para el mismo título/episodio. No hay push al
  cliente: hay que volver a abrir el título para recoger la caché completada.

Validación: `npm test` incluye fuentes que nunca responden y comprueba que no
se pierdan los enlaces de las fuentes rápidas. No sustituye una prueba de
proveedores reales desde el host publicado.

**Despliegue:** estos cambios deben llegar al servidor que figura en la URL del
addon instalado. Después comprueba `/health` (versión 3.11.1), `/diagnostico` y
`/debug/<id>?fresh=1`. Si el endpoint de streams devuelve enlaces pero el cliente
no los muestra, revisa la URL instalada y el ID/tipo solicitado. Si ambos
endpoints siguen vacíos, revisa los errores de las fuentes y la conectividad del
proxy; esta corrección no garantiza enlaces cuando el proveedor está caído o no
tiene ese título.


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
  con **las 31 fuentes activas por defecto** (v3.10.0: también los 4 players
  con scraper HLS y FacilitoPlay como enlace externo). La interfaz pública no
  muestra nombres de proveedores: solo una lista neutra ordenada por calidad
  (HLS, MP4/MKV/WebM y EXTERNO).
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

## Hydra (v3.11.0)

> Esta versión absorbe también la PR #16 (misma idea de las tres fuentes, con
> implementación más corta y sin `/diagnostico`): se conserva la de esta rama,
> que trae los parsers con sus propios tests y el diagnóstico en vivo.
> **v3.8.3** añadió el extractor compartido de HLS/MP4 y corrigió el registro
> de fuentes que el merge #17 había dejado en 5 activas. **v3.9.0** revisó las
> cinco webs de reproductores embebidos y añadió el scraper HLS/MP4 estático.
> **v3.10.0 activa TODO por defecto**: las **31 fuentes** (27 históricas +
> Vimeus, TukiPlay, VideoAPI y TONPlayer), el scraper y FacilitoPlay como
> **enlace externo** que se abre en el navegador. No se envían iframes a
> Stremio: la lista sigue siendo HLS/MP4 + enlaces externos. Además incorpora
> un **proxy HTTP/SOCKS5** para cuando el datacenter de BeamUp esté bloqueado.
> **v3.10.1** deja usuario, contraseña, host y puertos reales del proxy en
> `stremio-kdramahls/proxy.config.json`, por petición explícita, para que
> BeamUp lo use sin configurar secrets; `/health` y los logs los redactan.
> **v3.11.0** añade el **relay firmado de streams**: Stremio recibe URLs de
> Hydra y el addon reenvía manifiestos/segmentos por el proxy con las
> cabeceras del origen, sin depender de `proxyHeaders` ni de readers ajenos.

El addon se llama **Hydra** (`com.streamflix.hydra`) y mantiene **las 31
fuentes activas por defecto**, sin exclusiones experimentales ni filtros
implícitos. El tope de streams subió a **32** para que cada fuente tenga hueco.
En cada búsqueda participan **31**; `HYDRA_EMBEDS=1` sigue siendo solo una
palanca de depuración para volver a emitir iframes.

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


La lista de streams **no incluye iframes** (`EMBED`): era un reproductor de otra
web que Stremio no puede abrir dentro de su player. v3.10.0 activa todas las
fuentes sin reintroducirlos:

- El pipeline descarta `kind: 'iframe'` (`isPlayableResult`) salvo depuración,
  pero **sí consulta** FacilitoPlay y la entrega como `kind: 'external'`
  (pestaña nueva en el navegador). Los otros 4 players se consultan con el
  scraper HLS activo por defecto. `/health` muestra **31 fuentes, 31 activas**.
- La web no pinta la insignia `EMBED`, no abre iframes dentro del reproductor
  y solo acepta `externalUrl` con `external: true` (enlace externo → pestaña).
- `HYDRA_SCRAPE_EMBEDS=0` deja la búsqueda en 27 fuentes; `HYDRA_EMBEDS=1`
  vuelve a emitir iframes solo para depurar.

### Nuevas fuentes (v3.8.0)

| Fuente | Qué aporta | Cómo se resuelve |
|---|---|---|
| **Mundo Donghua** | donghua en español: series, películas, OVAs y especiales | buscador = catálogo completo filtrado en memoria; capítulos en `li.md-episode-item`; servidores en bloques **empaquetados** (packer) → StreamWish/VOE → `.m3u8` |
| **PelisPedia** (`pelispedia.is`) | películas y series en latino, castellano y VOSE | `/?s=`, `/pelicula/<slug>/` · `/serie/<slug>/`, capítulos `/capitulo/<slug>-temporada-<S>-capitulo-<E>/`; pestañas "OPCIÓN N" con iframes **trembed → fastream** (`.m3u8`) |
| **AnimeD23** | anime sub/lat/cast, películas y OVAs | `/?s=`, `/anime/<slug>/`, `/capitulo/<slug>-ep-<n>/` → contenedor `animed23.online/container.php` por idioma (**SUB/LAT/CAST**) → **Byse** (`.m3u8`) |

### Extractor de HLS y MP4 (v3.8.3, ampliado en v3.9.0)

`stremio-kdramahls/lib/directMedia.js` centraliza la extracción para esas tres
fuentes: normaliza entidades y escapes JS, desempaca bloques de Dean Edwards,
decodifica `atob`/Base64 y encuentra tanto **`.m3u8`** como **archivos
directos** (`.mp4`, `.m4v`, `.mkv`, `.webm`, `.mov`) en `<source>`, `file:`,
`data-player-url`, JSON del reproductor y enlaces sueltos. Los hosts de anuncios
y de descarga (MEGA, Gofile, Fireload…) se descartan. Los tres módulos lo usan
en su ficha/capítulo/contenedor, así que un MP4 escondido en un iframe ya no se
pierde.

Además hay una fachada por URL (`lib/extractor.js`) que **no necesita ID de
IMDb**: pegas la URL de una ficha, capítulo, contenedor o reproductor y devuelve
`hls[]` + `mp4[]`:

```bash
npm --prefix stremio-kdramahls run extract -- "https://…/capitulo/…" --format mp4 --json
npm --prefix stremio-kdramahls run extract -- --provider mdh --query "renegade immortal" --episode 164
```

En el addon desplegado:

| Ruta | Uso |
|---|---|
| `/extractor` | formulario web para pegar la URL y copiar/abrir los enlaces |
| `/extract?url=…&format=hls\|mp4\|all&season=1&episode=2` | API JSON (marca neutra; `?reveal=1` muestra el diagnóstico interno) |
| `/extract?url=https://…/master.m3u8` | devuelve el enlace directo sin descargar nada |

La API solo acepta URLs HTTP(S) públicas (bloquea localhost, IPs privadas y
metadatos de cloud) y no expone nombres de proveedores ni cabeceras de origen
salvo `reveal=1`. `deep=1` abre hasta 4 páginas de reproductor para buscar MP4
que el resolver HLS no entrega; el pipeline normal no paga ese coste.

### Scraper de reproductores embebidos (v3.9.0, activo por defecto en v3.10.0)

Se abrieron y documentaron las cinco webs del bloque de embeds (no solo sus
constructores de URL):

| Proveedor | Qué se confirmó en su web/docs | Decisión |
|---|---|---|
| **Vimeus** | `/e/movie?tmdb=…&view_key=…`, `/e/serie?tmdb=…&se=…&ep=…`, `referrerpolicy="origin"`, rotación de dominios y términos que prohíben ingeniería inversa y scraping agresivo | Scraper **por título, activo por defecto**, sin crawls de catálogo, con `view_key` redactado |
| **TukiPlay** | `/embed/movie/{id}`, `/embed/tv/{id}/{T}/{E}`, alias `/movie/…`, selector de servidores y `/api/v1/resolve` (hoy `api_key_not_configured`) | Scraper del HTML/JS del embed; el iframe queda de plan B |
| **VideoAPI** | `/e/movie|tv|anime|wwe/…`, generador `/api/v1/public/embed`, valida `Origin`/`Referer` y exige `referrerpolicy="origin"` | Scraper con cabeceras de iframe y normalización del generador |
| **TONPlayer** | `/play/movie/{id}`, `/play/tv/{id}[/{T}/{E}]`, sin API key, «convierte iframes a HLS cuando puede» | Scraper del player y de sus páginas de configuración |
| **FacilitoPlay** | `/e/pelicula|serie|anime/…`; documentación: «no tiene enlaces directos», no robots, no precarga, no ocultar el iframe | **Activa como enlace externo**, sin red nueva, sin HLS y sin iframe por defecto |

`lib/embedScraper.js` no ejecuta JavaScript: abre el embed con cabeceras
reales de navegador (`Referer`, `Origin`, `Sec-Fetch-Dest: iframe`), escanea
todas las capas del HTML/JS con `lib/directMedia.js` (`%XX`, cadenas
invertidas, concatenaciones, packer, `atob`/Base64, HLS camuflado
`?format=m3u8` y Azure `manifest(format=m3u8-aapl)`), sigue como máximo **6**
iframes/endpoints de configuración y verifica que el resultado sea reproducible.
Aplica el `Referer`/`Origin` de la página donde apareció el `.m3u8`, deduplica,
cachea 5 minutos y bloquea SSRF (localhost, IPs privadas, metadatos de cloud).
Si no encuentra HLS/MP4 devuelve el iframe original.

- **Pipeline de Stremio:** v3.10.0 activa el scraper **por defecto** y mete los
  4 players en la búsqueda por título/ID aunque `HYDRA_EMBEDS` siga apagado.
  Es por título, acotado y con fallback: nunca sustituye un iframe por una
  suposición. `HYDRA_SCRAPE_EMBEDS=0` lo apaga; con eso los 4 players salen de
  la búsqueda (quedan 27). FacilitoPlay entra siempre como `externalUrl`.
- **Extractor por URL:** `/extract`, `/extractor` y `npm run extract` usan el
  scraper automáticamente al pegar la URL de uno de esos players. FacilitoPlay
  responde con el motivo documentado y no hace ninguna petición.
- **Bases configurables:** `VIMEUS_ORIGIN`, `VIMEUS_REFERER`,
  `VIMEUS_VIEW_KEY`/`VIEW_KEY`, `TUKIPLAY_BASE`, `VIDEOAPI_BASE`,
  `TONPLAYER_BASE` y `FACILITOPLAY_BASE`.

```bash
npm --prefix stremio-kdramahls run extract -- "https://vimeus.com/e/movie?tmdb=550&view_key=…" --reveal
npm --prefix stremio-kdramahls test        # 402 tests
```

### Proxy saliente para BeamUp (v3.10.0, config en repo desde v3.10.1)

Si algunas webs bloquean la IP del datacenter, `lib/proxy.js` saca **todos**
los `fetch()` del addon por un proxy residencial. Se instala como dispatcher
global de `undici`, así que beneficia a IMDb, `getPage`, los resolvers, los
readers y el scraper sin tocar cada módulo.

**v3.10.1:** por petición explícita, los valores reales están en
`stremio-kdramahls/proxy.config.json` (`host`, `httpPort: 6969`,
`socksPort: 9696`, `username`, `password`, `defaultScheme: http`). BeamUp
**no necesita `beamup secrets`**: el addon lo lee por defecto al arrancar.

> ⚠️ Ese archivo queda **en el repo**. Cualquier `commit`/`push` de esta rama
> expone usuario y contraseña a quien pueda verla. Si prefieres no versionarlos,
> borra `proxy.config.json` (o pon `HYDRA_PROXY_NO_CONFIG=1`) y usa
> `HYDRA_PROXY_URL` como secreto de entorno.

```bash
# Sobrescribir la config del repo sin editar archivos:
beamup secrets HYDRA_PROXY_URL 'http://USUARIO:PASSWORD@host:6969'
# o usar el puerto SOCKS5 con la misma config del repo:
beamup secrets HYDRA_PROXY_SCHEME socks5
# apagar / ignorar:
beamup secrets HYDRA_PROXY_DISABLE 1
beamup secrets HYDRA_PROXY_NO_CONFIG 1
```

- `/health` y los logs muestran `***:***`; `check:live` verifica que el JSON
  público **no contenga** el usuario ni la contraseña en claro.
- Prioridad: `HYDRA_PROXY_URL` > `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` (con
  `HYDRA_PROXY_USE_ENV=1`) > `proxy.config.json`.
- `HYDRA_PROXY_SCHEME=socks5` / `HYDRA_PROXY_PORT` cambian esquema/puerto;
  `NO_PROXY` / `HYDRA_PROXY_NO_PROXY` eximen hosts (localhost y `127.0.0.1`
  siempre). Soporta Basic en HTTP y usuario/contraseña en SOCKS5, con túnel
  `CONNECT` para HTTPS. `PROXY_TEMPLATE` se ignora para no encadenar proxies.
- `/health` publica `proxy: { enabled, kind, target, noProxy, source, reason }`.
  Los tests de red usan servidores locales y credenciales ficticias; los de
  configuración solo comprueban la redacción y no conectan al proxy real.

### Relay de streams HLS/MP4 (v3.11.0)

El proxy anterior resuelve **por dónde sale la petición**, pero Stremio seguía
recibiendo la URL del CDN con `proxyHeaders`. El relay da un paso más: Hydra
entrega una **URL firmada de sí mismo** (`/relay.m3u8?t=…`) y hace de
retransmisor entre Stremio y el origen:

```
Stremio ──> BeamUp /relay.m3u8?t=… ──> flashproxy ──> CDN (.m3u8 / .ts / .mp4)
                  ▲                         │
                  └── reescribe el playlist ─┘
```

- `lib/mediaRelay.js` reescribe **todas** las URIs del playlist: variantes,
  segmentos, `#EXT-X-KEY:URI=…`, `#EXT-X-MAP:URI=…` y URLs absolutas, para que
  cada una vuelva a entrar por el relay con el mismo `Referer`/`Origin`/UA.
- Los segmentos y MP4 se **pipean** sin guardar el vídeo en memoria; se respetan
  `Range` y las respuestas `206`. Los `.m3u8` sí se leen para reescribirlos.
- No es un proxy abierto: el token va firmado con HMAC, caduca, solo acepta
  hosts públicos (anti-SSRF) y limita redirecciones. Sin token válido: `400`.
- Activo por defecto para HLS. `HYDRA_RELAY=0` vuelve a `proxyHeaders`;
  `HYDRA_RELAY_VIDEO=1` también relay de MP4/MKV/WebM; `HYDRA_RELAY_SECRET`
  hace el token estable entre reinicios; `HYDRA_RELAY_TTL` y
  `HYDRA_RELAY_TIMEOUT` ajustan caducidad y tiempo por petición.
- `check:live` comprueba que `/relay.m3u8?t=bad` devuelve `400` y que `/health`
  publica `relay: { enabled, video, ttlMs, secret }`.

### Todo lo que Stremio reproduce

El pipeline ya no es "solo HLS". Ahora entrega **cualquier enlace compatible con
Stremio**:

- HLS (`.m3u8`) a través del **relay firmado** de Hydra, que aplica el
  `Referer`/`Origin` del origen y sale por el proxy. Con `HYDRA_RELAY=0` vuelve
  al formato clásico con `proxyHeaders`.
- **Archivos directos**: `.mp4`, `.m4v`, `.mkv`, `.webm`, `.mov`. Se entregan
  como `url` sin proxy (`notWebReady: false`) porque los abre el reproductor
  nativo. La marca `kind: 'video'` se pone automáticamente por extensión, así
  que **cualquier fuente** puede aportar un MP4 (antes solo FreePelis).
- Fichas externas (`externalUrl` → pestaña nueva).
- **Nada de iframes**: `HYDRA_EMBEDS=0` por defecto (con `1` vuelven solo para
  depurar). FacilitoPlay **sí se consulta**, pero se entrega como ficha externa
  (`externalUrl` → pestaña nueva), no como `EMBED`/iframe.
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
la ausencia de nombres de proveedores en manifiesto/landing/`/extractor`/
`/health`/streams, el extractor directo sin red, el caso sin red de
FacilitoPlay, el estado del proxy **sin credenciales en claro**, el rechazo de
tokens inválidos en `/relay` y las **31 fuentes activas por defecto** (27 si se
apaga el scraper a mano).

```
npm --prefix stremio-kdramahls test        # 402 tests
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
