import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { pinnedRequest } from '../../src/host/pinned-request.mjs';

function serve(t, handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      t.after(
        () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(done);
          }),
      );
      resolve(server.address().port);
    });
  });
}

const request = (port, path, extra = {}) =>
  pinnedRequest({
    url: new URL(`http://pinned.example.test:${port}${path}`),
    address: '127.0.0.1',
    family: 4,
    method: 'GET',
    headers: {},
    timeoutMs: 2_000,
    maxBytes: 1024,
    transport: http,
    ...extra,
  });

test('the request connects to the pinned address and keeps the original host header', async (t) => {
  const seen = [];
  const port = await serve(t, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ host: req.headers.host, method: req.method, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(201, { 'X-One': 'a', 'Set-Cookie': ['b=1', 'c=2'] });
      res.end('done');
    });
  });
  const out = await request(port, '/in', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hi' });
  assert.deepEqual(seen, [{ host: `pinned.example.test:${port}`, method: 'POST', body: 'hi' }]);
  assert.deepEqual(
    [out.status, out.headers['x-one'], out.headers['set-cookie'], out.bytes.toString('utf8')],
    [201, 'a', 'b=1, c=2', 'done'],
  );
});

test('a redirect comes back as a status and is not followed', async (t) => {
  let hits = 0;
  const port = await serve(t, (_req, res) => {
    hits += 1;
    res.writeHead(302, { Location: 'http://127.0.0.1:1/' });
    res.end();
  });
  const out = await request(port, '/');
  assert.deepEqual([out.status, out.headers.location, hits], [302, 'http://127.0.0.1:1/', 1]);
});
