'use strict';

// El módulo lee el entorno al cargarse: se configura antes del require.
process.env.RELAY_TOKEN = 'test-token-relay-123';
process.env.RELAY_TIMEOUT_MS = '500';

const test = require('node:test');
const assert = require('node:assert');
const relay = require('../lib/relay');
const http = require('../lib/http');

test.afterEach(() => relay._reset());

test('checkToken: compara el secreto sin filtrar longitud', () => {
  assert.equal(relay.checkToken('test-token-relay-123'), true);
  assert.equal(relay.checkToken('test-token-relay-124'), false);
  assert.equal(relay.checkToken(''), false);
  assert.equal(relay.checkToken(undefined), false);
});

test('sin agente conectado el relay está offline y lo dice', async () => {
  assert.equal(relay.enabled(), true);
  assert.equal(relay.online(), false);
  await assert.rejects(
    () => relay.request({ url: 'https://x.example/' }),
    (e) => e.relay === true && e.relayKind === 'offline'
  );
});

test('poll + request: el agente recibe el trabajo y su resultado despierta la petición', async () => {
  const waiting = relay.poll(2000); // el agente pregunta…
  assert.equal(relay.online(), true);

  const answer = relay.request({
    url: 'https://sitio.example/serie/x/',
    method: 'GET',
    headers: { 'User-Agent': 'UA' },
    redirect: 'manual',
  });

  const job = await waiting; // …y recibe el trabajo
  assert.equal(job.url, 'https://sitio.example/serie/x/');
  assert.equal(job.redirect, 'manual');
  assert.equal(job.headers['User-Agent'], 'UA');

  assert.equal(relay.deliver(job.id, {
    status: 200,
    url: job.url,
    headers: [['content-type', 'text/html; charset=utf-8']],
    body: '<html>Vincenzo</html>',
  }), true);

  const res = await answer;
  assert.equal(res.status, 200);
  assert.equal(res.ok, true);
  assert.equal(await res.text(), '<html>Vincenzo</html>');
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
});

test('toResponse: conserva varias cookies y el estado de error', () => {
  const res = relay.toResponse({
    status: 403,
    url: 'https://x.example/',
    headers: [['set-cookie', 'a=1; Path=/'], ['set-cookie', 'b=2; Path=/'], ['server', 'cloudflare']],
    body: 'Just a moment…',
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 403);
  assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
  assert.equal(res.headers.get('server'), 'cloudflare');
});

test('deliver de un trabajo desconocido no explota', () => {
  assert.equal(relay.deliver('no-existe', { status: 200 }), false);
});

test('si el agente contesta con error, la petición se rechaza con relayKind=agent', async () => {
  const waiting = relay.poll(2000);
  const answer = relay.request({ url: 'https://roto.example/' });
  const job = await waiting;
  relay.deliver(job.id, { id: job.id, error: 'getaddrinfo ENOTFOUND' });
  await assert.rejects(answer, (e) => e.relayKind === 'agent' && /ENOTFOUND/.test(e.message));
});

test('si el agente no contesta, la petición caduca (relayKind=timeout)', async () => {
  await relay.poll(2000);
  await assert.rejects(
    () => relay.request({ url: 'https://lento.example/' }),
    (e) => e.relayKind === 'timeout'
  );
});

test('http.outbound usa el agente cuando está conectado', async () => {
  const waiting = relay.poll(2000);
  const answer = http.outbound('https://sitio.example/a', {
    headers: { Accept: 'text/html' },
    redirect: 'manual',
  });
  const job = await waiting;
  assert.equal(job.url, 'https://sitio.example/a');
  relay.deliver(job.id, { status: 200, body: 'ok', headers: [['content-type', 'text/html']] });
  const res = await answer;
  assert.equal(await res.text(), 'ok');
});

test('http.outbound cae a la IP del hosting si no hay agente (RELAY_FALLBACK=1)', async () => {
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
    const res = await http.outbound('https://sitio.example/b', { headers: {} });
    assert.equal(await res.text(), 'desde el hosting');
    assert.deepEqual(calls, ['https://sitio.example/b']);
  } finally {
    global.fetch = real;
  }
});

test('status(): informa del agente, la cola y los contadores', async () => {
  const waiting = relay.poll(2000);
  const answer = relay.request({ url: 'https://sitio.example/c' });
  const job = await waiting;
  const st = relay.status();
  assert.equal(st.enabled, true);
  assert.equal(st.online, true);
  assert.equal(st.pending, 1);
  relay.deliver(job.id, { status: 200, body: 'x' });
  await answer;
  assert.equal(relay.status().stats.ok >= 1, true);
});
