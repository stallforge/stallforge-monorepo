import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createCaller, parseBase, readSessionToken } from '../src/runtime.mjs';

test('parseBase accepts https and loopback http only', () => {
  assert.equal(parseBase('https://shop.example.test').href, 'https://shop.example.test/');
  assert.equal(parseBase('http://127.0.0.1:3000').hostname, '127.0.0.1');
  assert.throws(() => parseBase('ftp://x'), TypeError);
  assert.throws(() => parseBase('https://user:pass@shop.example.test'), TypeError);
  assert.throws(() => parseBase('https://shop.example.test?x=1'), TypeError);
  assert.throws(() => parseBase('http://example.test'), TypeError);
});

test('runtime refuses unsafe path and header values', async () => {
  const invoke = createCaller({
    baseUrl: 'http://127.0.0.1:9/',
    publishableKey: 'pk_example',
    operations: {
      getItem: {
        method: 'GET',
        path: '/items/{id}',
        params: [{ in: 'path', name: 'id', required: true }],
        body: false,
      },
      withHeader: {
        method: 'GET',
        path: '/items',
        params: [{ in: 'header', name: 'X-Demo', required: true }],
        body: false,
      },
    },
    fetch: async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  await assert.rejects(() => invoke('getItem', { id: '../x' }), TypeError);
  await assert.rejects(() => invoke('getItem', { id: 'a/b' }), TypeError);
  await assert.rejects(() => invoke('getItem', { id: 'a?b' }), TypeError);
  await assert.rejects(() => invoke('withHeader', { 'X-Demo': 'a\nb' }), TypeError);
  await assert.rejects(() => invoke('withHeader', { customerSession: 'bad;token' }), TypeError);
});

test('redirect responses are returned and not followed', async () => {
  await new Promise((resolve, reject) => {
    let hits = 0;
    const server = createServer((req, res) => {
      hits += 1;
      if (req.url === '/go') {
        res.statusCode = 301;
        res.setHeader('location', '/elsewhere');
        res.end();
        return;
      }
      res.statusCode = 200;
      res.end('followed');
    });
    server.listen(0, '127.0.0.1', async () => {
      try {
        const { port } = server.address();
        const invoke = createCaller({
          baseUrl: `http://127.0.0.1:${port}/`,
          publishableKey: 'pk_example',
          operations: {
            go: { method: 'GET', path: '/go', params: [], body: false },
          },
        });
        const result = await invoke('go', {});
        assert.equal(result.ok, true);
        assert.equal(result.status, 301);
        assert.equal(result.headers.get('location'), '/elsewhere');
        assert.equal(hits, 1);
        server.close(() => resolve());
      } catch (error) {
        server.close(() => reject(error));
      }
    });
  });
});

test('readSessionToken reads sf_sid from set-cookie', () => {
  const headers = new Headers();
  headers.append('set-cookie', 'sf_sid=session_example; Path=/; HttpOnly');
  headers.append('set-cookie', 'other=1');
  assert.equal(readSessionToken(headers), 'session_example');
  assert.equal(readSessionToken(new Headers()), null);
});
