'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { baseUrl, landingPage } = require('../server');

const beamupHeaders = {
  'x-forwarded-host': '7e2a912be9c9-kdrama-hls',
  host: '7e2a912be9c9-kdrama-hls:5000',
  'x-forwarded-proto': 'https',
};
const PUBLIC = 'https://7e2a912be9c9-kdrama-hls.baby-beamup.club';

function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try { return fn(); }
  finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('baseUrl: reconstruye el dominio público de BeamUp desde el host interno', () => {
  withEnv({ PUBLIC_BASE_URL: undefined, ADDON_BASE_URL: undefined }, () => {
    assert.equal(baseUrl({ headers: beamupHeaders }), PUBLIC);
  });
});

test('baseUrl: respeta un dominio público reenviado (y listas separadas por coma)', () => {
  withEnv({ PUBLIC_BASE_URL: undefined, ADDON_BASE_URL: undefined }, () => {
    assert.equal(baseUrl({ headers: {
      'x-forwarded-host': 'kdrama-hls.onrender.com, proxy',
      host: 'kdrama-hls:5000',
      'x-forwarded-proto': 'https, http',
    } }), 'https://kdrama-hls.onrender.com');
  });
});

test('baseUrl: PUBLIC_BASE_URL gana sobre las cabeceras y quita la barra final', () => {
  withEnv({ PUBLIC_BASE_URL: 'https://addon.ejemplo.com/', ADDON_BASE_URL: undefined }, () => {
    assert.equal(baseUrl({ headers: beamupHeaders }), 'https://addon.ejemplo.com');
  });
});

test('baseUrl: en local sigue usando http://localhost', () => {
  withEnv({ PUBLIC_BASE_URL: undefined, ADDON_BASE_URL: undefined }, () => {
    assert.equal(baseUrl({ headers: { host: 'localhost:7000' } }), 'http://localhost:7000');
    assert.equal(baseUrl({ headers: { host: '127.0.0.1:7000' } }), 'http://127.0.0.1:7000');
  });
});

test('baseUrl: el sufijo de BeamUp es configurable', () => {
  withEnv({
    PUBLIC_BASE_URL: undefined, ADDON_BASE_URL: undefined,
    BEAMUP_PUBLIC_SUFFIX: 'otro-beamup.club',
  }, () => {
    assert.equal(baseUrl({ headers: beamupHeaders }),
      'https://7e2a912be9c9-kdrama-hls.otro-beamup.club');
  });
});

test('baseUrl: un PUBLIC_BASE_URL con host interno de BeamUp se normaliza', () => {
  withEnv({
    PUBLIC_BASE_URL: 'https://7e2a912be9c9-kdrama-hls',
    ADDON_BASE_URL: undefined, BEAMUP_PUBLIC_SUFFIX: undefined,
  }, () => {
    assert.equal(baseUrl({ headers: beamupHeaders }), PUBLIC);
  });
});

test('baseUrl: sin x-forwarded-host, el host interno también se normaliza', () => {
  withEnv({ PUBLIC_BASE_URL: undefined, ADDON_BASE_URL: undefined, BEAMUP_PUBLIC_SUFFIX: undefined }, () => {
    assert.equal(baseUrl({ headers: {
      host: '7e2a912be9c9-kdrama-hls',
      'x-forwarded-proto': 'https',
    } }), PUBLIC);
  });
});

test('baseUrl: ADDON_BASE_URL interno también se normaliza', () => {
  withEnv({
    PUBLIC_BASE_URL: undefined, ADDON_BASE_URL: 'https://7e2a912be9c9-kdrama-hls/',
    BEAMUP_PUBLIC_SUFFIX: undefined,
  }, () => {
    assert.equal(baseUrl({ headers: beamupHeaders }), PUBLIC);
  });
});

test('landingPage: el enlace de instalación apunta al dominio público', () => {
  withEnv({ PUBLIC_BASE_URL: undefined, ADDON_BASE_URL: undefined }, () => {
    const html = landingPage({ headers: beamupHeaders });
    assert.ok(html.includes(`href="${PUBLIC}/manifest.json"`), 'falta el manifest público');
    assert.ok(html.includes(`stremio://7e2a912be9c9-kdrama-hls.baby-beamup.club/manifest.json`),
      'falta el enlace stremio:// correcto');
    assert.ok(!html.includes('https://7e2a912be9c9-kdrama-hls/manifest.json'),
      'sigue apareciendo el enlace roto sin dominio');
  });
});
