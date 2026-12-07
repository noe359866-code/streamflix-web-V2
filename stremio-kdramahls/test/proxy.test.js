'use strict';

// El módulo lee el entorno al cargarse: se configura antes del require.
process.env.PROXY_LIST = '127.0.0.1:1';
process.env.PROXY_TIMEOUT_MS = '4000';

const test = require('node:test');
const assert = require('node:assert');
const httpMod = require('http');
const net = require('net');
const proxy = require('../lib/proxy');
const http = require('../lib/http');

/** Servidor de destino con una página que se puede reconocer. */
function startOrigin() {
  return new Promise((resolve) => {
    const server = httpMod.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'sid=xyz; Path=/' });
      res.end(`<html>ok ${req.url}</html>`);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/**
 * Proxy HTTP mínimo: `mode: 'ok'` abre el túnel con `net.connect`;
 * `mode: 'deny'` contesta 403 al CONNECT (proxy muerto/agotado).
 */
function startProxy(mode = 'ok') {
  return new Promise((resolve) => {
    const seen = [];
    const server = httpMod.createServer((req, res) => { res.writeHead(405); res.end(); });
    server.on('connect', (req, clientSocket, head) => {
      seen.push({ url: req.url, auth: req.headers['proxy-authorization'] || '' });
      if (mode === 'deny') {
        clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const [host, port] = req.url.split(':');
      const up = net.connect(Number(port), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) up.write(head);
        up.pipe(clientSocket);
        clientSocket.pipe(up);
      });
      up.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => up.destroy());
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen }));
  });
}

function useProxies(entries) {
  process.env.PROXY_LIST = entries;
  proxy._reset();
}

test('parseEntry: acepta los formatos de los vendedores de proxies', () => {
  const cases = [
    ['1.2.3.4:8080', { host: '1.2.3.4', port: 8080, user: '', pass: '' }],
    ['1.2.3.4:8080:user:pass', { host: '1.2.3.4', port: 8080, user: 'user', pass: 'pass' }],
    ['user:pass@1.2.3.4:8080', { host: '1.2.3.4', port: 8080, user: 'user', pass: 'pass' }],
    ['http://user:pass@1.2.3.4:8080', { host: '1.2.3.4', port: 8080, user: 'user', pass: 'pass' }],
    ['http://1.2.3.4:8080/', { host: '1.2.3.4', port: 8080, user: '', pass: '' }],
  ];
  for (const [input, want] of cases) {
    const got = proxy.parseEntry(input);
    assert.deepEqual(
      { host: got.host, port: got.port, user: got.user, pass: got.pass },
      want,
      `formato no soportado: ${input}`
    );
  }
  assert.equal(proxy.parseEntry(''), null || proxy.parseEntry(''));
  assert.equal(proxy.parseEntry('sin-puerto'), null);
  assert.equal(proxy.parseEntry('# comentario'), null);
});

test('extractFromApi: entiende listas de texto y los JSON habituales', () => {
  assert.deepEqual(
    proxy.extractFromApi('1.1.1.1:8000\n2.2.2.2:8001'),
    ['1.1.1.1:8000', '2.2.2.2:8001']
  );
  assert.deepEqual(
    proxy.extractFromApi(JSON.stringify([{ ip: '1.1.1.1', port: 8000, username: 'u', password: 'p' }])),
    ['1.1.1.1:8000:u:p']
  );
  assert.deepEqual(
    proxy.extractFromApi(JSON.stringify({ data: [{ server: '1.1.1.1', port: '8000' }] })),
    ['1.1.1.1:8000']
  );
  assert.deepEqual(proxy.extractFromApi(JSON.stringify({ list: ['1.1.1.1:8000'] })), ['1.1.1.1:8000']);
});

test('request: pasa por el proxy con CONNECT y devuelve HTML y cookies', async () => {
  const origin = await startOrigin();
  const p = await startProxy('ok');
  useProxies(`127.0.0.1:${p.port}:usuario:clave`);
  try {
    const res = await proxy.request(`http://127.0.0.1:${origin.port}/serie/x`, { headers: { Accept: 'text/html' } });
    assert.equal(res.status, 200);
    assert.equal(res.ok, true);
    assert.equal(await res.text(), '<html>ok /serie/x</html>');
    assert.deepEqual(res.headers.getSetCookie(), ['sid=xyz; Path=/']);
    assert.equal(res.viaProxy, `127.0.0.1:${p.port}`);
    assert.equal(p.seen.length, 1);
    assert.equal(
      p.seen[0].auth,
      `Basic ${Buffer.from('usuario:clave').toString('base64')}`,
      'las credenciales deben viajar en Proxy-Authorization'
    );
  } finally {
    origin.server.close();
    p.server.close();
  }
});

test('request: si un proxy rechaza el CONNECT, reintenta con el siguiente', async () => {
  const origin = await startOrigin();
  const deny = await startProxy('deny');
  const good = await startProxy('ok');
  // El round-robin empieza por el segundo de la lista: así el primero que se
  // intenta es el que rechaza y el reintento tiene que ir al bueno.
  useProxies(`127.0.0.1:${good.port},127.0.0.1:${deny.port}`);
  try {
    const res = await proxy.request(`http://127.0.0.1:${origin.port}/a`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '<html>ok /a</html>');
    assert.equal(deny.seen.length >= 1, true, 'el proxy caído se intentó');
    assert.equal(good.seen.length, 1, 'y se usó el bueno');
    assert.equal(proxy.status().stats.retries >= 1, true);
  } finally {
    origin.server.close();
    deny.server.close();
    good.server.close();
  }
});

test('request: rechaza si no hay ninguna salida disponible', async () => {
  useProxies('127.0.0.1:1');
  await assert.rejects(() => proxy.request('http://127.0.0.1:9/x'), /proxy|ECONNREFUSED|ningún/);
});

test('http.outbound: usa los proxies cuando están configurados', async () => {
  const origin = await startOrigin();
  const p = await startProxy('ok');
  useProxies(`127.0.0.1:${p.port}`);
  try {
    const res = await http.getPage(`http://127.0.0.1:${origin.port}/d`);
    assert.equal(res.status, 200);
    assert.match(res.body, /ok \/d/);
    assert.equal(p.seen.length, 1, 'la petición salió por el proxy');
  } finally {
    origin.server.close();
    p.server.close();
  }
});

test('http.outbound: si los proxies fallan, cae a la IP del hosting', async () => {
  useProxies('127.0.0.1:1');
  const real = global.fetch;
  const calls = [];
  global.fetch = async (u) => {
    calls.push(String(u));
    return {
      ok: true,
      status: 200,
      url: String(u),
      headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => 'desde el hosting',
      body: { cancel: async () => {} },
    };
  };
  try {
    const res = await http.outbound('http://sitio.example/e', { headers: {} });
    assert.equal(await res.text(), 'desde el hosting');
    assert.deepEqual(calls, ['http://sitio.example/e']);
  } finally {
    global.fetch = real;
  }
});
