# Nuvio Latam Plugins

Este repositorio contiene exclusivamente plugins/providers para **Nuvio**.

Los plugins buscan streams y subtítulos para películas y series en español latino. El código fuente está en `nuvio-plugins/plugins/`, las utilidades compartidas en `nuvio-plugins/lib/` y los bundles que carga Nuvio en `nuvio-plugins/providers/`.

## Desarrollo

Requiere Node.js 22.

```bash
cd nuvio-plugins
npm ci
npm run build
npm test
npm run validate
npm run test:sandbox
```

También se pueden ejecutar los comandos principales desde la raíz:

```bash
npm run build
npm test
npm run validate
npm run test:sandbox
```

Para probar un provider contra los sitios reales (puede verse afectado por bloqueos y cambios de esos sitios):

```bash
cd nuvio-plugins
node dev/live.js pelisjuanita
```

## Instalación en Nuvio

En Nuvio, añade como repositorio el `manifest.json` publicado en GitHub. Para este repositorio, la ruta es:

```text
https://raw.githubusercontent.com/noe359866-code/streamflix-web-V2/main/nuvio-plugins/manifest.json
```

La documentación técnica, providers disponibles, formato de streams y diagnóstico están en [`nuvio-plugins/README.md`](nuvio-plugins/README.md).
