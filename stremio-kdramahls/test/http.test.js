'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('../lib/http');

function fakeRes({ status = 200, body = '', headers = {} } = {}) {
  const h = new Map(Object.entries(headers));
  return {
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: {
      get: (k) => (h.has(k) ? h.get(k) : null),
      getSetCookie: () => [],
    },
    text: async () => body,
    body: { cancel: async () => {} },
  };
}

const PAGE = '<html><body><h1>Vincenzo</h1><a href="/serie/vincenzo/">Vincenzo</a></body></html>'.padEnd(900, ' ');

test('readerUrl: codifica o deja la URL según la plantilla', () => {
  assert.equal(
    http.readerUrl('https://api.allorigins.win/raw?url={urlenc}', 'https://x.com/?s=a b'),
    'https://api.allorigins.win/raw?url=https%3A%2F%2Fx.com%2F%3Fs%3Da%20b'
  );
  assert.equal(http.readerUrl('https://r.jina.ai/{url}', 'https://x.com/a'), 'https://r.jina.ai/https://x.com/a');
});

test('getPageFallback: si el sitio devuelve 503 se usa un reader', async () => {
  const real = global.fetch;
  const calls = [];
  global.fetch = async (u) => {
    calls.push(String(u));
    if (String(u).startsWith('https://503a.example.com')) {
      return fakeRes({ status: 503, body: '<html><body>Service Unavailable</body></html>' });
    }
    return fakeRes({ status: 200, body: PAGE, headers: { server: 'reader' } });
  };
  try {
    const page = await http.getPageFallback('https://503a.example.com/?s=vincenzo', { timeoutMs: 2000 });
    assert.match(page.body, /Vincenzo/);
    assert.equal(page.via, 'r.jina.ai');
    assert.equal(calls.length, 2);
  } finally {
    global.fetch = real;
  }
});

test('getPageFallback: recuerda el host y va directo al reader la próxima vez', async () => {
  const real = global.fetch;
  const calls = [];
  global.fetch = async (u) => {
    calls.push(String(u));
    if (String(u).startsWith('https://503b.example.com')) {
      return fakeRes({ status: 503, body: 'nope' });
    }
    return fakeRes({ status: 200, body: PAGE });
  };
  try {
    await http.getPageFallback('https://503b.example.com/?s=a', { timeoutMs: 2000 });
    calls.length = 0;
    const page = await http.getPageFallback('https://503b.example.com/?s=b', { timeoutMs: 2000 });
    assert.match(page.body, /Vincenzo/);
    assert.equal(calls.length, 1, 'la segunda vez no debe tocar el sitio');
    assert.ok(!calls[0].startsWith('https://503b.example.com'));
  } finally {
    global.fetch = real;
  }
});

test('getPageFallback: el error final arrastra el cuerpo del 503', async () => {
  const real = global.fetch;
  global.fetch = async (u) => {
    if (String(u).startsWith('https://503c.example.com')) {
      return fakeRes({ status: 503, body: '<html><title>Just a moment...</title></html>' });
    }
    return fakeRes({ status: 500, body: 'reader caído' });
  };
  try {
    await assert.rejects(
      () => http.getPageFallback('https://503c.example.com/?s=x', { timeoutMs: 2000 }),
      (e) => /503/.test(e.message) && /Just a moment/.test(e.message)
    );
  } finally {
    global.fetch = real;
  }
});

test('HTTP: reconoce HLS por MIME sin descargar el manifiesto como HTML', async () => {
  const real = global.fetch;
  let read = false;
  global.fetch = async () => ({ ...fakeRes({ headers: { 'content-type': 'application/vnd.apple.mpegurl' } }),
    text: async () => { read = true; return '#EXTM3U'; } });
  try {
    const page = await http.getPage('https://mime.example.com/signed/123', { safeUrls: true });
    assert.equal(page.directMedia, true);
    assert.equal(read, false);
  } finally { global.fetch = real; }
});

test('HTTP: safeUrls rechaza redirecciones privadas antes de pedir el destino', async () => {
  const real = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; return fakeRes({ status: 302,
    headers: { location: 'http://169.254.169.254/latest/meta-data' } }); };
  try {
    await assert.rejects(() => http.getPage('https://redirect.example.com/player', { safeUrls: true }), /anti-SSRF/);
    assert.equal(calls, 1);
  } finally { global.fetch = real; }
});
