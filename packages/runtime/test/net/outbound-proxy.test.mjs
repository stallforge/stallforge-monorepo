import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { envName } from '../../src/config/index.mjs';
import { pinnedRequest } from '../../src/host/pinned-request.mjs';
import {
  createOutboundProxy,
  createTunnelAgent,
  OutboundProxyError,
  parseProxyAddress,
} from '../../src/net/outbound-proxy.mjs';

test('parseProxyAddress accepts plain addresses and refuses bad shapes', () => {
  assert.equal(parseProxyAddress(''), null);
  assert.equal(parseProxyAddress(null), null);
  assert.deepEqual(parseProxyAddress('http://10.0.0.5:3128'), {
    protocol: 'http:',
    host: '10.0.0.5',
    port: 3128,
  });
  assert.deepEqual(parseProxyAddress('https://proxy.internal.test:8443'), {
    protocol: 'https:',
    host: 'proxy.internal.test',
    port: 8443,
  });
  for (const value of [
    'http://10.0.0.5',
    'http://10.0.0.5:3128/path',
    'http://10.0.0.5:3128?x=1',
    'http://10.0.0.5:3128#h',
    'http://user:pass@10.0.0.5:3128',
    'ftp://10.0.0.5:3128',
    'not-an-address',
  ]) {
    assert.throws(
      () => parseProxyAddress(value),
      (error) => error instanceof OutboundProxyError && error.code === 'proxy_invalid',
    );
  }
  assert.throws(
    () => parseProxyAddress(`http://${'a'.repeat(190)}.test:1`),
    (error) => error.code === 'proxy_invalid',
  );
});

function listenConnect(t, onConnect) {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => res.end());
    server.on('connect', onConnect);
    server.listen(0, '127.0.0.1', () => {
      t.after(
        () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(done);
          }),
      );
      resolve({ port: server.address().port });
    });
  });
}

function listenTarget(t, body = 'through-proxy') {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(body);
    });
    server.listen(0, '127.0.0.1', () => {
      t.after(
        () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(done);
          }),
      );
      resolve({ port: server.address().port });
    });
  });
}

test('tunnel agent CONNECTs to the checked address literal and fails on 502', async (t) => {
  const seen = [];
  const proxy = await listenConnect(t, (req, socket) => {
    seen.push(req.url);
    if (req.url.includes('9.9.9.9')) {
      socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      socket.destroy();
      return;
    }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.end();
  });
  const agentOk = createTunnelAgent({
    proxy: { protocol: 'http:', host: '127.0.0.1', port: proxy.port },
    target: { address: '8.8.8.8', port: 443 },
    tlsConnect: ({ socket }) => socket,
  });
  await new Promise((resolve, reject) => {
    agentOk.createConnection({ servername: 'example.test' }, (error, socket) => {
      if (error) reject(error);
      else {
        socket.destroy();
        resolve(null);
      }
    });
  });
  assert.deepEqual(seen, ['8.8.8.8:443']);

  const agentBad = createTunnelAgent({
    proxy: { protocol: 'http:', host: '127.0.0.1', port: proxy.port },
    target: { address: '9.9.9.9', port: 443 },
    tlsConnect: ({ socket }) => socket,
  });
  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        agentBad.createConnection({ servername: 'example.test' }, (error, socket) => {
          if (error) reject(error);
          else {
            socket.destroy();
            resolve(null);
          }
        });
      }),
    (error) => error instanceof OutboundProxyError && error.code === 'proxy_refused',
  );
});

test('pinnedRequest with a tunnel agent reaches a local target through CONNECT', async (t) => {
  const target = await listenTarget(t);
  const proxy = await listenConnect(t, (req, clientSocket, head) => {
    assert.equal(req.url, `127.0.0.1:${target.port}`);
    const upstream = net.connect({ host: '127.0.0.1', port: target.port }, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  const tunnel = createTunnelAgent({
    proxy: { protocol: 'http:', host: '127.0.0.1', port: proxy.port },
    target: { address: '127.0.0.1', port: target.port },
    tlsConnect: ({ socket }) => socket,
  });
  // http.request rejects an https.Agent; keep the CONNECT createConnection on an http.Agent.
  const agent = Object.assign(new http.Agent(), {
    createConnection: (options, callback) => tunnel.createConnection(options, callback),
  });
  const answer = await pinnedRequest({
    url: new URL(`http://example.test/hello`),
    address: '127.0.0.1',
    family: 4,
    method: 'GET',
    headers: { host: 'example.test' },
    timeoutMs: 2000,
    maxBytes: 1024,
    transport: http,
    agent,
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.bytes.toString('utf8'), 'through-proxy');

  const direct = await pinnedRequest({
    url: new URL(`http://127.0.0.1:${target.port}/hello`),
    address: '127.0.0.1',
    family: 4,
    method: 'GET',
    headers: {},
    timeoutMs: 2000,
    maxBytes: 1024,
    transport: http,
  });
  assert.equal(direct.status, 200);
});

test('createOutboundProxy caches, keeps last good value, and fails closed on invalid', async () => {
  let reads = 0;
  let value = '';
  let now = 1000;
  const proxy = createOutboundProxy({
    read: async () => {
      reads += 1;
      return value;
    },
    clock: () => now,
    cacheMs: 100,
  });
  assert.equal(await proxy.current(), null);
  assert.equal(reads, 1);
  now = 1050;
  assert.equal(await proxy.current(), null);
  assert.equal(reads, 1);

  value = 'http://10.0.0.5:3128';
  now = 1200;
  assert.deepEqual(await proxy.current(), { protocol: 'http:', host: '10.0.0.5', port: 3128 });

  value = 'http://10.0.0.5:3128/bad';
  now = 1400;
  await assert.rejects(
    () => proxy.current(),
    (error) => error.code === 'proxy_invalid',
  );

  value = 'http://10.0.0.5:3128';
  now = 1600;
  assert.deepEqual(await proxy.current(), { protocol: 'http:', host: '10.0.0.5', port: 3128 });

  let first = true;
  const failing = createOutboundProxy({
    read: async () => {
      if (first) {
        first = false;
        throw new Error('store closed');
      }
      return '';
    },
  });
  await assert.rejects(
    () => failing.current(),
    (error) => error.code === 'proxy_unreadable',
  );
});

test('environment variables do not change createOutboundProxy', async () => {
  const prefixed = envName('OUTBOUND_PROXY');
  const keys = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', prefixed];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) process.env[key] = 'http://evil.test:1';
  try {
    const proxy = createOutboundProxy({ read: async () => '' });
    assert.equal(await proxy.current(), null);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
