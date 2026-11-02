'use strict';

/**
 * Proxy saliente (`lib/proxy.js`). Todo con servidores LOCALES y credenciales
 * ficticias: no se guarda ni se prueba ningún secreto real del usuario.
 *
 * Se prueba HTTP (absolute-form + CONNECT implícito vía ProxyAgent), SOCKS5
 * con usuario/contraseña, NO_PROXY, redacción y restauración del dispatcher.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { getGlobalDispatcher } = require('undici');
const proxy = require('../lib/proxy');
const proxyConfig = require('../proxy.config.json');

const ORIGINAL = getGlobalDispatcher();

function withEnv(values, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(values)) {
    saved.set(k, process.env[k]);
    if (v == null) delete process.env[k];
    else process.env[k] = String(v);
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function startTarget(text) {
  const server = http.createServer((_req, res) => res.end(text));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

/** Proxy HTTP local: acepta absolute-form y exige Proxy-Authorization. */
async function startHttpProxy(targetPort, onHit) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    onHit && onHit(req);
    const auth = req.headers['proxy-authorization'] || '';
    if (!auth.startsWith('Basic ')) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' });
      res.end('sin auth');
      return;
    }
    let path = '/';
    try { path = new URL(req.url).pathname; } catch (_) { /* ya es ruta */ }
    const up = http.request({
      hostname: '127.0.0.1', port: targetPort, path, method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${targetPort}` },
    }, (upRes) => {
      res.writeHead(upRes.statusCode || 200, upRes.headers);
      upRes.pipe(res);
    });
    up.on('error', (e) => { res.writeHead(502); res.end(String(e.message)); });
    req.pipe(up);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, hits: () => hits };
}

/** SOCKS5 local con auth usuario/contraseña y CONNECT a un target local. */
async function startSocks5(targetPort, onHit) {
  let hits = 0;
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let state = 'greeting';
    const send = (b) => sock.write(Buffer.from(b));
    const need = (n) => buf.length >= n;
    const take = (n) => { const out = buf.subarray(0, n); buf = buf.subarray(n); return out; };

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (state === 'greeting') {
          if (!need(2)) break;
          const [ver, n] = take(2);
          if (!need(n)) { buf = Buffer.concat([Buffer.from([ver, n]), buf]); break; }
          const methods = take(n);
          const auth = [...methods].includes(2);
          send([5, auth ? 2 : 0]);
          state = auth ? 'auth' : 'connect';
          if (!auth) continue;
        }
        if (state === 'auth') {
          if (!need(2)) break;
          const [aver, ulen] = take(2);
          if (!need(ulen + 1)) { buf = Buffer.concat([Buffer.from([aver, ulen]), buf]); break; }
          take(ulen);
          const plen = take(1)[0];
          if (!need(plen)) { buf = Buffer.concat([Buffer.from([plen]), buf]); break; }
          take(plen);
          send([1, 0]); // usuario/contraseña OK
          state = 'connect';
        }
        if (state === 'connect') {
          if (!need(4)) break;
          const head = take(4);
          const atyp = head[3];
          let addrLen = atyp === 1 ? 4 : atyp === 4 ? 16 : 0;
          if (atyp === 3) {
            if (!need(1)) { buf = Buffer.concat([head, buf]); break; }
            addrLen = buf[0] + 1;
          }
          if (!need(addrLen + 2)) { buf = Buffer.concat([head, buf]); break; }
          take(addrLen);
          take(2);
          send([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
          state = 'pipe';
          hits += 1;
          onHit && onHit();
          const up = net.connect(targetPort, '127.0.0.1', () => {
            sock.pipe(up);
            up.pipe(sock);
          });
          up.on('error', () => sock.destroy());
          if (buf.length) up.write(buf);
          buf = Buffer.alloc(0);
          break;
        }
        break;
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, hits: () => hits };
}

function close(...servers) {
  for (const s of servers) {
    try { s.close(); } catch (_) { /* noop */ }
  }
}

test('proxy: redacta credenciales y respeta NO_PROXY', async (t) => {
  t.after(() => proxy.resetProxy());
  proxy.resetProxy();
  assert.equal(
    proxy.redactUri('http://USUARIO:PASSWORD@proxy.example.test:6969'),
    'http://***:***@proxy.example.test:6969/'
  );
  assert.equal(
    proxy.redactUri('socks5://USUARIO:PASSWORD@proxy.example.test:9696'),
    'socks5://***:***@proxy.example.test:9696'
  );

  const m = proxy.buildNoProxyMatcher('localhost,127.0.0.1,.example.test,*.cdn.test:8443,other.test');
  assert.equal(m(new URL('http://localhost/')), false);
  assert.equal(m(new URL('http://127.0.0.1:7000/')), false);
  assert.equal(m(new URL('https://api.example.test/v1')), false);
  assert.equal(m(new URL('https://a.cdn.test:8443/v')), false);
  assert.equal(m(new URL('https://a.cdn.test:443/v')), true, 'el puerto no coincide');
  assert.equal(m(new URL('https://other.test/')), false);
  assert.equal(m(new URL('https://public.test/')), true);
  assert.equal(proxy.buildNoProxyMatcher('*')(new URL('https://public.test/')), false);
});

test('proxy: desactivado sin variable, con DISABLE o esquema inválido', async (t) => {
  t.after(() => proxy.resetProxy());
  await withEnv({
    HYDRA_PROXY_NO_CONFIG: '1', HYDRA_PROXY_SCHEME: null, HYDRA_PROXY_PORT: null,
    HYDRA_PROXY_URL: null, HYDRA_PROXY_DISABLE: null, HYDRA_PROXY_USE_ENV: null,
    HTTPS_PROXY: null, HTTP_PROXY: null, ALL_PROXY: null,
  }, () => {
    proxy.resetProxy();
    let s = proxy.proxyStatus();
    assert.equal(s.enabled, false);
    assert.equal(s.target, null);

    proxy.resetProxy();
    process.env.HYDRA_PROXY_URL = 'http://u:p@127.0.0.1:1';
    process.env.HYDRA_PROXY_DISABLE = '1';
    s = proxy.proxyStatus();
    assert.equal(s.enabled, false);

    proxy.resetProxy();
    delete process.env.HYDRA_PROXY_DISABLE;
    process.env.HYDRA_PROXY_URL = 'ftp://u:p@127.0.0.1:1';
    s = proxy.proxyStatus();
    assert.equal(s.enabled, false);
    assert.match(s.reason, /no soportado/);
  });
});

test('proxy: usa proxy.config.json del repo por defecto y redacta secretos', async (t) => {
  t.after(() => proxy.resetProxy());
  await withEnv({
    HYDRA_PROXY_URL: null, HYDRA_PROXY_DISABLE: null, HYDRA_PROXY_USE_ENV: null,
    HYDRA_PROXY_NO_CONFIG: null, HYDRA_PROXY_SCHEME: null, HYDRA_PROXY_PORT: null,
    HTTPS_PROXY: null, HTTP_PROXY: null, ALL_PROXY: null,
    NO_PROXY: null, no_proxy: null, HYDRA_PROXY_NO_PROXY: null,
  }, () => {
    proxy.resetProxy();
    const s = proxy.proxyStatus();
    assert.equal(s.enabled, true, 'el repo trae la config por petición del usuario');
    assert.equal(s.source, 'repo');
    assert.equal(s.kind, 'http', 'defaultScheme=http');
    assert.match(s.target, /\*\*\*:\*\*\*/);
    assert.ok(s.target.includes(String(proxyConfig.httpPort)));
    const raw = JSON.stringify(s);
    assert.ok(!raw.includes(proxyConfig.username), 'usuario en claro');
    assert.ok(!raw.includes(proxyConfig.password), 'contraseña en claro');
  });
});

test('proxy: HYDRA_PROXY_SCHEME=socks5 elige el puerto SOCKS del repo', async (t) => {
  t.after(() => proxy.resetProxy());
  await withEnv({
    HYDRA_PROXY_URL: null, HYDRA_PROXY_DISABLE: null, HYDRA_PROXY_USE_ENV: null,
    HYDRA_PROXY_NO_CONFIG: null, HYDRA_PROXY_SCHEME: 'socks5', HYDRA_PROXY_PORT: null,
    HTTPS_PROXY: null, HTTP_PROXY: null, ALL_PROXY: null,
    NO_PROXY: null, no_proxy: null, HYDRA_PROXY_NO_PROXY: null,
  }, () => {
    proxy.resetProxy();
    const s = proxy.proxyStatus();
    assert.equal(s.enabled, true);
    assert.equal(s.kind, 'socks');
    assert.ok(s.target.includes(String(proxyConfig.socksPort)));
    assert.ok(!JSON.stringify(s).includes(proxyConfig.password));
  });
});

test('proxy: HYDRA_PROXY_URL sigue teniendo prioridad sobre el repo', async (t) => {
  t.after(() => proxy.resetProxy());
  await withEnv({
    HYDRA_PROXY_URL: 'http://override:secret@127.0.0.1:1',
    HYDRA_PROXY_DISABLE: null, HYDRA_PROXY_USE_ENV: null,
    HYDRA_PROXY_NO_CONFIG: null, HYDRA_PROXY_SCHEME: null, HYDRA_PROXY_PORT: null,
    HTTPS_PROXY: null, HTTP_PROXY: null, ALL_PROXY: null,
    NO_PROXY: null, no_proxy: null, HYDRA_PROXY_NO_PROXY: null,
  }, () => {
    proxy.resetProxy();
    const s = proxy.proxyStatus();
    assert.equal(s.source, 'env');
    assert.equal(s.kind, 'http');
    assert.ok(s.target.includes('127.0.0.1:1'));
  });
});

test('proxy: HTTP con Basic auth, y NO_PROXY deja pasar lo local', async (t) => {
  const target = await startTarget('TARGET_HTTP');
  const hp = await startHttpProxy(target.port, () => {});
  t.after(() => { proxy.resetProxy(); close(target.server, hp.server); });
  await withEnv({
    HYDRA_PROXY_NO_CONFIG: '1', HYDRA_PROXY_SCHEME: null, HYDRA_PROXY_PORT: null,
    HYDRA_PROXY_URL: null, HYDRA_PROXY_DISABLE: null, HYDRA_PROXY_USE_ENV: null,
    NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: null, HYDRA_PROXY_NO_PROXY: null,
    HTTPS_PROXY: null, HTTP_PROXY: null, ALL_PROXY: null,
  }, async () => {
    proxy.resetProxy();
    process.env.HYDRA_PROXY_URL = `http://u:p@127.0.0.1:${hp.port}`;
    const s = proxy.installProxy();
    assert.equal(s.enabled, true);
    assert.equal(s.kind, 'http');
    assert.match(s.target, /\*\*\*:\*\*\*/);
    assert.doesNotMatch(JSON.stringify(s), /u:p@/);

    const via = await fetch('http://target.test/');
    assert.equal(via.status, 200);
    assert.equal(await via.text(), 'TARGET_HTTP');
    assert.equal(hp.hits(), 1, 'la petición salió por el proxy');

    const direct = await fetch(`http://127.0.0.1:${target.port}/`);
    assert.equal(await direct.text(), 'TARGET_HTTP');
    assert.equal(hp.hits(), 1, '127.0.0.1 NO vuelve a pasar por el proxy');
  });
});

test('proxy: SOCKS5 con usuario/contraseña (HTTP sobre SOCKS)', async (t) => {
  const target = await startTarget('TARGET_SOCKS');
  const sp = await startSocks5(target.port, () => {});
  t.after(() => { proxy.resetProxy(); close(target.server, sp.server); });
  await withEnv({
    HYDRA_PROXY_NO_CONFIG: '1', HYDRA_PROXY_SCHEME: null, HYDRA_PROXY_PORT: null,
    HYDRA_PROXY_URL: null, HYDRA_PROXY_DISABLE: null, HYDRA_PROXY_USE_ENV: null,
    NO_PROXY: '', no_proxy: '', HYDRA_PROXY_NO_PROXY: null,
    HTTPS_PROXY: null, HTTP_PROXY: null, ALL_PROXY: null,
  }, async () => {
    proxy.resetProxy();
    process.env.HYDRA_PROXY_URL = `socks5://u:p@127.0.0.1:${sp.port}`;
    const s = proxy.installProxy();
    assert.equal(s.enabled, true);
    assert.equal(s.kind, 'socks');
    assert.doesNotMatch(JSON.stringify(s), /u:p@/);

    const res = await fetch('http://target.test/');
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'TARGET_SOCKS');
    assert.equal(sp.hits(), 1);
  });
});

test('proxy: HYDRA_PROXY_USE_ENV=1 acepta HTTPS_PROXY estándar', async (t) => {
  const target = await startTarget('TARGET_ENV');
  const hp = await startHttpProxy(target.port, () => {});
  t.after(() => { proxy.resetProxy(); close(target.server, hp.server); });
  await withEnv({
    HYDRA_PROXY_NO_CONFIG: '1', HYDRA_PROXY_SCHEME: null, HYDRA_PROXY_PORT: null,
    HYDRA_PROXY_URL: null, HYDRA_PROXY_DISABLE: null, HYDRA_PROXY_USE_ENV: '1',
    HTTPS_PROXY: `http://u:p@127.0.0.1:${hp.port}`,
    HTTP_PROXY: null, ALL_PROXY: null, NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: null, HYDRA_PROXY_NO_PROXY: null,
  }, async () => {
    proxy.resetProxy();
    const s = proxy.installProxy();
    assert.equal(s.enabled, true);
    const res = await fetch('http://target.test/');
    assert.equal(await res.text(), 'TARGET_ENV');
    assert.equal(hp.hits(), 1);
  });
});

test('proxy: resetProxy restaura el dispatcher global original', async (t) => {
  t.after(() => proxy.resetProxy());
  await withEnv({ HYDRA_PROXY_URL: 'socks5://u:p@127.0.0.1:1', HYDRA_PROXY_NO_CONFIG: '1', HYDRA_PROXY_SCHEME: null, HYDRA_PROXY_PORT: null }, () => {
    proxy.resetProxy();
    proxy.installProxy();
    assert.notEqual(getGlobalDispatcher(), ORIGINAL);
    proxy.resetProxy();
    assert.equal(getGlobalDispatcher(), ORIGINAL);
  });
});

test('proxy: players directos por defecto; configurable sin afectar a doramas', async () => {
  await withEnv({ HYDRA_PLAYERS_DIRECT: undefined }, async () => {
    const hosts = proxy.directPlayerHosts();
    assert.deepEqual(hosts, ['vimeus.com', 'videoapi.la', 'unlimplay.com', 'facilitoplay.com']);
    const matcher = proxy.buildNoProxyMatcher(hosts.join(','));
    assert.equal(matcher(new URL('https://videoapi.la/e/movie/550')), false);
    assert.equal(matcher(new URL('https://doramasyt.com/')), true);
  });
  await withEnv({ HYDRA_PLAYERS_DIRECT: '0' }, async () => {
    assert.deepEqual(proxy.directPlayerHosts(), []);
  });
});
