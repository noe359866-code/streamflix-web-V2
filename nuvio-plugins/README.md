# Nuvio Latam Plugins

Plugins (providers) de **Nuvio** para cuatro webs en español. Cada provider corre
dentro de la app (QuickJS/Hermes), recibe el **TMDB ID** del título y devuelve
los HLS listos para el reproductor nativo.

| Provider | Web | Contenido | Idiomas | Cadena |
|---|---|---|---|---|
| `flixlatam` | [flixlatam.com](https://flixlatam.com/) | Películas, series, anime, doramas | es | `/search?s=` → ficha → `/vidurl/` (AES-256-CBC) o embed externo → HLS |
| `moviemaster` | [demo.moviemaster.lat](https://demo.moviemaster.lat/) | Películas y series | LAT / ESP / SUB | `/search?q=` → `/movie` \| `/series` → `PM_UI` → `/servers` → `/video` → HLS |
| `pelisjuanita` | [pelisjuanita.org](https://pelisjuanita.org/) | Películas y series | es | `/api/rest/v1/search` → `content` → `episodes` → player `videoapp.mov` → Vimeos/VideoAPI |
| `youplex` | [www.youplex.site](https://www.youplex.site/) | Películas y series | es / en | `api.youplex.site/scrape` firmado (HMAC) + payload cifrado → HLS |

> Los plugins solo **buscan streams**: no añaden catálogos, pósters ni subtítulos.

## Instalación en Nuvio

Los plugins solo funcionan en la **versión sideloaded** (APK de GitHub Releases o
build propio), no en la de Play Store/App Store.

1. Sube esta carpeta a un repo público de GitHub (por ejemplo `tu-usuario/nuvio-latam-plugins`).
2. En Nuvio: **Ajustes → Contenido y descubrimiento → Plugins → Añadir repositorio**.
3. Pega la URL del manifest:
   ```
   https://raw.githubusercontent.com/TU_USUARIO/TU_REPO/main/nuvio-plugins/manifest.json
   ```
   (ajusta la rama y la ruta según dónde quede la carpeta).
4. Refresca el repositorio y **activa los providers** que quieras (llegan
   apagados por defecto hasta que los enciendas).
5. Verifica que **Enable plugin providers globally** esté encendido y abre una
   película o un episodio: los resultados aparecen junto a los de tus addons.

Para probar sin subir nada: **Ajustes → Developer → Plugin Tester**, carga
`providers/moviemaster.js` por URL (o pega el archivo) y usa un TMDB ID.

## Desarrollo

```bash
cd nuvio-plugins
npm install            # solo esbuild (dev)
npm run build          # plugins/*.js -> providers/*.js (transpila async/await)
npm run build -- flixlatam
npm run check          # falla si queda async/await en la salida
npm test               # pruebas sin red (crypto, packer, dataLink, Youplex, los 4 providers con fetch simulado)
npm run serve          # http://0.0.0.0:3000/manifest.json para el Plugin Tester
```

Prueba real contra los sitios (desde la compu, no dentro de la app):

```bash
npm run test:live -- --provider=pelisjuanita --id=1399 --type=tv --season=1 --episode=1
npm run test:live -- --provider=flixlatam   --id=912649 --type=movie --probe
npm run test:live -- --all --id=550 --type=movie
```

`--probe` pide la primera URL con `Range: bytes=0-2048` para confirmar que el
CDN responde; `--probe` también muestra si el cuerpo empieza con `#EXTM3U`.

### Estructura

```
manifest.json          lista de providers que lee Nuvio
plugins/*.js           código fuente (un archivo por provider)
providers/*.js         salida compilada — es lo que descarga Nuvio
lib/core.js            HTTP con timeout/reintentos, TMDB, normalización, scoring
lib/crypto.js          SHA-256, AES-256-CBC, HMAC, base64 (JS puro)
lib/resolvers.js       embed69/vidurl (dataLink), P.A.C.K.E.R., VidHide, Vimeos, VOE, netu
lib/players.js         player de MovieMaster (PM_UI → /servers → /video)
build.js               esbuild CJS, target es2016 (generadores en vez de async/await)
dev/test.js            prueba en vivo contra los sitios
dev/offline.test.js    pruebas sin red (+ integración con fetch simulado)
dev/serve.js           servidor local para el Plugin Tester
```

### Reglas del runtime (por qué el código se ve así)

- **Nada de `async/await` a mano** en `providers/`: Hermes lanza
  `SyntaxError: async functions are unsupported`. `build.js` transpila a
  generadores con `esbuild --target=es2016`.
- **Sin** `require()` dinámico, `Buffer`, `crypto`, `URL`, `URLSearchParams`,
  `TextDecoder` obligatorio. Solo `fetch`, `console`, `setTimeout`, `atob`/`btoa`.
  Por eso el SHA-256/AES/HMAC están escritos a mano en `lib/crypto.js`.
- **Sin `AbortController`**: los timeouts se hacen con `Promise.race` +
  `setTimeout`.
- Cada provider devuelve `[]` (nunca lanza) si el sitio cambia o está caído.

### Formato del stream

```js
{
  name: "FlixLatam · VidHide",   // proveedor + servidor
  title: "1080p · VidHide",       // calidad + idioma/servidor
  url: "https://…/master.m3u8",
  quality: "1080p",
  headers: { "User-Agent": "…", Referer: "…" }
}
```

## Estado y mantenimiento

Estos sitios cambian de dominio, de player y de ofuscación sin avisar. Lo que
puede romperse primero:

- **FlixLatam**: el esquema `dataLink` + `LINK_CHALLENGE`/`LINK_SALT`. Si cambia,
  revisa `deriveKey()`/`parseVidurlPage()` en `lib/resolvers.js`. También existe
  el respaldo por iframes (`/vidurl/`, embed69, VOE, netu).
- **MovieMaster**: el handshake `PM_UI → /servers → /video`. Los endpoints están
  en `lib/players.js`.
- **PelisJuanita**: API REST estable, pero el `player_url` apunta a
  `videoapp.mov`, que a su vez embebe Vimeos/VideoAPI; si ese host desaparece, el
  provider devuelve vacío.
- **Youplex**: la API firma con HMAC (`X-Scraper-Token`) y cifra la respuesta
  (keystream SHA-256 + tag HMAC). La clave está en `plugins/youplex.js`; si la
  rotan, hay que actualizarla. Como respaldo se siguen los iframes de la ficha.

## Aviso

Este repo no aloja ni distribuye contenido: solo automatiza búsquedas en sitios
de terceros, igual que un navegador. Los derechos del contenido son de sus
titulares y el uso es responsabilidad de quien instala los plugins.
