# K-Drama HLS · Addon Stremio (solo streams)

Addon de Stremio que **solo devuelve streams**. No añade catálogos ni fichas:
no vas a ver listas nuevas ni búsquedas dentro del addon.

> **Cómo funciona:** abres cualquier serie en Stremio → el addon recibe
> el ID de IMDb (`tt1234567` o `tt1234567:1:3`) → resuelve el título real
> (incluido el título en español) → lo busca en **DoramasYT**, **DoramasFlix**
> (`.co` y `.in`), **Doramasia**, **TuDorama**, **DoramaExpress** y
> **DoramasFlix.beer** → devuelve
> únicamente enlaces **HLS (`.m3u8`)** del episodio que estás viendo.
> Cualquier MP4/MKV se descarta.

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

Las tres primeras comparten motor (`lib/doramasflix.js`, plantilla Next.js +
API GraphQL); las tres últimas usan el adaptador WordPress genérico
(`lib/wordpress.js`). El `label` que aparece en cada stream es el de la web de
la que sale, así que en Stremio se distingue el origen.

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

4. **Relay doméstico**: si prefieres no pagar un proxy, el addon puede pedirle
   las peticiones a **tu propio equipo** (`relay-agent.js`) por long-poll, de
   modo que salgan con tu IP de casa. Ver
   [Relay doméstico](#relay-doméstico-tu-ip-residencial).

**Qué NO se puede hacer desde el addon:** resolver el desafío de Cloudflare
por software (requiere navegador real o servicio de terceros) ni saltarse el
bloqueo cambiando de región del hosting: BeamUp/Render son datacenter igual.
La vía real es el proxy, el relay doméstico o self-hosting en una IP doméstica.

## Relay doméstico (tu IP residencial)

> **La idea obvia no funciona tal cual.** Un servidor no puede originar una
> conexión *desde* la IP del usuario que pide el stream: la conexión nace donde
> corre el proceso. La IP del usuario en Stremio casi siempre está detrás de
> NAT/CGNAT (nadie puede entrar desde fuera), y el protocolo de Stremio no
> permite que el reproductor resuelva embeds por ti. Lo único que se puede
> hacer con la IP del cliente es *saber* cuál es, no *usarla*.
>
> Detalle importante: **la reproducción del `.m3u8` ya sale de tu IP** (lo abre
> Stremio en tu dispositivo). Lo que está bloqueado es la fase de *scraping*
> (buscar la ficha, abrir el embed) porque la hace el servidor desde BeamUp.

Este modo invierte el flujo: el addon deja los trabajos en una cola y un agente
que tú ejecutas en casa los recoge, los ejecuta con tu IP y devuelve el
resultado. Sin abrir puertos, sin IP fija y sin tocar el router.

```
addon (BeamUp)                      tu equipo
   │  GET /relay/poll?token=…  ◄──────────────┐  (long-poll de 25 s)
   ├─ job {url, method, headers} ─────────────►│
   │                                    fetch(url)  ← IP residencial
   │  POST /relay/result {status, headers, body}
   ◄──────────────────────────────────────────┘
```

### Puesta en marcha

```bash
# 1) Secreto compartido (guárdalo: va en el hosting y en el agente)
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"

# 2) Actívalo en el hosting
beamup secrets RELAY_TOKEN <secreto>      # BeamUp
#   Render: Environment → RELAY_TOKEN · Docker: -e RELAY_TOKEN=…

# 3) Aparte, en tu PC (debe estar encendido mientras ves la serie)
node relay-agent.js --server=https://<id>-kdrama-hls.baby-beamup.club --token=<secreto>

# 4) Comprueba que el addon te ve
node relay-agent.js --server=… --token=… --check
```

Con el agente conectado, **todas** las peticiones de scraping salen de tu IP.
Si lo cierras (o el equipo se suspende), el addon vuelve solo a la IP del
hosting: no se rompe nada, simplemente vuelve el bloqueo de Cloudflare.
`RELAY_FALLBACK=0` desactiva ese respaldo para que el fallo sea visible.

### Qué mirar

| Dónde | Qué dice |
|---|---|
| `/health` → `relay.online` | `true` = hay agente conectado ahora mismo |
| `/health` → `relay.stats` | `jobs` / `ok` / `failed` / `fallbacks` |
| `relay.online=false` | agente apagado: todo va por la IP del hosting |
| consola del agente | una línea por petición: estado, URL y ms |

### Avisos

- El token da acceso a un proxy con tu IP: no lo publiques ni lo commitees.
  El addon compara en tiempo constante, y `/relay/status` y `/health` ocultan
  la IP del agente a quien no presenta el token.
- Cloudflare también mira el *fingerprint* TLS/HTTP, no solo la IP: con IP
  residencial el desafío casi siempre desaparece, pero no es matemático.
- Si no quieres tener un equipo encendido, la alternativa es un proxy
  residencial/móvil de pago vía `PROXY_TEMPLATE`.

**Si prefieres no gastar tiempo en DoramasYT**, desactívala y quédate con las
que sí responden desde el hosting:

```bash
ADDON_SOURCES=dyt,dfx-dfx,dfx-dfi,dfx-dsa,wp-tdr,wp-dex,wp-dfb   # por defecto: todas
ADDON_SOURCES=dfx-dfx,dfx-dfi,dfx-dsa,wp-tdr,wp-dex,wp-dfb      # sin DoramasYT
```

## Proxies con IP residencial (proxy5 y similares)

Si no quieres depender de tener tu PC encendido, el siguiente escalón es un
**proxy de pago**. Ojo con el matiz: lo que resuelve el bloqueo de Cloudflare
es la **IP residencial/móvil**, no el proxy en sí.

| Tipo | ¿Sirve contra Cloudflare? | Coste | Notas |
|---|---|---|---|
| **Relay doméstico** (arriba) | sí, es tu IP | gratis | tu equipo encendido |
| **Residencial / móvil de pago** | sí | por GB o por petición | siempre disponible |
| **Datacenter** (proxy5 `fpr`, la mayoría de listas baratas) | casi nunca | muy barato | Cloudflare los tiene fichados |

**Sobre proxy5** concretamente: es un **vendedor de IPs**, no un servicio de
scraping. Su producto `fpr` son listas de IPs estáticas (datacenter, con
usuario/contraseña o binding por IP) y el `ppr` es rotativo con sesiones
pegajosas. Las listas estáticas baratas **no arreglan el desafío**: son el
mismo tipo de ASN que BeamUp, así que Cloudflare las bloquea igual o antes.
Lo interesante de ellos es el producto rotativo **si el pool es residencial** —
confírmalo antes de pagar, porque si es datacenter rotativo estás comprando el
mismo problema con otra IP.

Ventaja real del proxy frente al relay: que **el vídeo no pasa por él**.
Stremio abre el `.m3u8` desde tu dispositivo, así que por el proxy solo viajan
HTML/JSON de scraping (decenas de KB por episodio): un plan por GB rinde
muchísimo. También puedes combinar los dos: proxy de respaldo cuando el agente
doméstico está apagado.

### Configuración

El addon entiende el formato clásico `host:puerto` con credenciales, hablando
por HTTP `CONNECT` (sin dependencias nuevas):

```bash
# Lista estática (varios proxies = rotación + reintento automático)
PROXY_LIST='1.2.3.4:8080:usuario:clave,5.6.7.8:8080:usuario:clave' npm start

# O una API que devuelve la lista (proxy5 y la mayoría de paneles)
PROXY_API_URL='https://api.proxy5.net/api/iplist/…'
PROXY_API_KEY='Basic …'          # tal cual la genere el panel
```

Se aceptan también `usuario:clave@host:puerto`, `http://…` y respuestas JSON
con `ip`/`host` + `port` + `username`/`password`. Cada petición sale por un
proxy distinto (round-robin); si uno contesta 403/429/5xx o un desafío de
Cloudflare, se aparca 2 minutos y se reintenta con otro. Si no queda ninguno,
se cae a la IP del hosting (`PROXY_FALLBACK=0` para que falle en vez de caer).

Orden de salida del addon: **relay doméstico → proxies → IP del hosting**.
`PROXY_TEMPLATE` (proxies "por URL") sigue funcionando para servicios que
reciben la URL como parámetro, pero no se mezcla con `PROXY_LIST`.

### Comprobar

`/health` incluye:

```json
"proxy": {
  "configured": true, "servers": 12, "cooling": 1,
  "stats": { "ok": 87, "failed": 3, "retries": 2, "challenges": 1, "lastError": "" }
}
```

`challenges` es el número que importa: si sube, los proxies que compraste
**están siendo desafiados** (típico de datacenter) y no vas a ganar nada
insistiendo.

## Variables de entorno

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | `7000` (`5000` en BeamUp) | puerto HTTP |
| `ADDON_SOURCES` | todas | limitar fuentes: `dyt,dfx-dfx,dfx-dfi,dfx-dsa,wp-tdr,wp-dex,wp-dfb` |
| `DFX_MIRRORS` | `dfx,dfi,dsa` | espejos de la familia DoramasFlix/Doramasia |
| `WP_SITES` | `tdr,dex,dfb` | sitios WordPress (TuDorama, DoramaExpress, DoramasFlix.beer) |
| `PROXY_TEMPLATE` | vacío | proxy/scraper para las peticiones (`{url}`) |
| `PROXY_TEMPLATE_RAW` | `0` | no codificar la URL al pasar la URL al proxy |
| `PROXY_LIST` | vacío | proxies `host:puerto[:usuario:clave]` separados por comas |
| `PROXY_API_URL` | vacío | endpoint que devuelve la lista de proxies |
| `PROXY_API_KEY` | vacío | `Authorization` para esa API (`Basic …`) |
| `PROXY_RETRIES` | `2` | reintentos con otro proxy si uno falla o es desafiado |
| `PROXY_COOLDOWN_MS` | `120000` | cuarentena de un proxy que falló |
| `PROXY_FALLBACK` | `1` | `0` = si todos los proxies fallan, no usar la IP del hosting |
| `RELAY_TOKEN` | vacío | activa el relay doméstico (secreto ≥8 caracteres) |
| `RELAY_FALLBACK` | `1` | `0` = si el agente no está, no usar la IP del hosting |
| `RELAY_TIMEOUT_MS` | `15000` | espera máxima por trabajo antes de rendirse |
| `RELAY_MAX_JOBS` | `64` | peticiones en vuelo antes de rechazar nuevas |
| `WP_READER_FALLBACK` | `1` | si un sitio WP rechaza la IP del hosting, reintentar por un lector público |
| `READERS` | `r.jina.ai`, allorigins, codetabs | lectores de respaldo, en orden (`{url}` / `{urlenc}`) |
| `BLOCK_MS` | `1200000` | minutos (ms) que un host bloqueado queda aparcado |
| `VERIFY_HLS` | `1` | verificar que el `.m3u8` es un manifiesto real |
| `STREAM_BUDGET_MS` | `40000` | presupuesto por petición de streams |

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
npm test    # 146 tests unitarios (parsers, IMDb, emparejamiento, pipeline, HLS, relay, proxies)
```

Estructura:

```
stremio-kdramahls/
├── addon.js            # manifiesto (solo stream) + handler de streams
├── server.js           # HTTP: addon, /debug, /health, /relay/* y página de instalación
├── relay-agent.js      # agente doméstico (se ejecuta en tu PC, no en el hosting)
├── lib/
│   ├── imdb.js           # ID de IMDb -> títulos (Cinemeta, IMDb, TMDB)
│   ├── match.js          # similitud de títulos + mapeo de temporada/episodio
│   ├── pipeline.js       # IMDb -> búsqueda -> ficha -> embeds -> HLS
│   ├── doramasyt.js      # ficha, caplist, players, /reproductor
│   ├── doramasflix.js    # familia Next.js: .co / .in / Doramasia (espejos)
│   ├── wordpress.js      # adaptador WP: TuDorama, DoramaExpress y .beer
│   ├── blocklist.js      # hosts bloqueados (Cloudflare) con caducidad
│   ├── resolvers.js      # Filemoon, Vidhide, StreamWish, Lulu, Byse, genérico
│   ├── http.js           # fetch con cookies, redirects manuales, proxy, relay, límites
│   ├── relay.js          # cola + long-poll del agente doméstico (IP residencial)
│   ├── proxy.js          # proxies host:puerto (CONNECT), rotación y reintento
│   ├── cache.js          # caché TTL en memoria
│   └── util.js           # URLs, filtro HLS, packer, concurrencia
└── test/               # tests (node:test, sin red)
```

Variables de entorno:

| Variable | Defecto | Uso |
|---|---|---|
| `PORT` | `7000` | Puerto HTTP |
| `STREAM_BUDGET_MS` | `40000` | Presupuesto máximo por petición de streams |
| `RELAY_TOKEN` | vacío | relay doméstico activado (ver arriba) |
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
  petición se corta a los `STREAM_BUDGET_MS` (40 s por defecto).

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
