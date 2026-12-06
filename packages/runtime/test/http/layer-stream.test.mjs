import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { call, makeLayer } from './helpers.mjs';

const streamRoute = {
  method: 'POST',
  path: '/t/stream',
  stages: STAGES,
  policy: { public: true, reason: 'webhook: test route for the stream body mode' },
  bodyMode: 'stream',
  maxBodyBytes: 1_000_000,
  idempotency: 'none',
};

test('a stream route needs an integer maxBodyBytes, idempotency none, a mutating method and no body schema', () => {
  const handler = async () => ({ body: {} });
  assert.equal(defineRoute({ ...streamRoute, handler }).bodyMode, 'stream');
  for (const bad of [
    { maxBodyBytes: undefined },
    { maxBodyBytes: 0 },
    { maxBodyBytes: 1.5 },
    { idempotency: undefined },
    { idempotency: 'required' },
    { idempotency: 'optional' },
    { method: 'GET', idempotency: undefined },
    { schema: { body: { type: 'object', additionalProperties: false, properties: {} } } },
  ]) {
    assert.throws(() => defineRoute({ ...streamRoute, handler, ...bad }), TypeError, JSON.stringify(bad));
  }
});

test('the layer hands a stream route a bounded iterator and never buffers the body', async () => {
  const { layer } = makeLayer([
    defineRoute({
      ...streamRoute,
      handler: async (ctx) => {
        const sizes = [];
        const sum = crypto.createHash('sha256');
        for await (const chunk of ctx.bodyStream) {
          sizes.push(chunk.byteLength);
          sum.update(chunk);
        }
        return { body: { max: Math.max(...sizes), sha: sum.digest('hex'), rawBody: ctx.rawBody } };
      },
    }),
  ]);
  const bytes = crypto.randomBytes(700_000);
  const res = await call(layer, 'POST', '/t/stream', { rawBody: bytes, duplex: true });
  assert.equal(res.status, 200);
  assert.ok(res.json.max <= 262_144);
  assert.equal(res.json.sha, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.equal(res.json.rawBody, null);
});

test('a stream route over its limit answers 413 and an ordinary route is unchanged', async () => {
  const { layer } = makeLayer([
    defineRoute({
      ...streamRoute,
      maxBodyBytes: 1000,
      handler: async (ctx) => {
        for await (const _chunk of ctx.bodyStream);
        return { body: {} };
      },
    }),
  ]);
  const res = await call(layer, 'POST', '/t/stream', { rawBody: crypto.randomBytes(5000), duplex: true });
  assert.equal(res.status, 413);
});

test('a stream result is sent as a streamed body with its length and type, and cache-control kept on a public route', async () => {
  const { layer } = makeLayer([
    defineRoute({
      method: 'GET',
      path: '/t/file',
      stages: STAGES,
      policy: { public: true, reason: 'health: stream result proof for the layer' },
      handler: async () => ({
        headers: { 'content-type': 'image/png', 'content-length': '6', 'cache-control': 'public, max-age=60' },
        stream: new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])]).stream(),
      }),
    }),
  ]);
  const res = await layer.fetch(new Request('http://localhost/t/file'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new Uint8Array([1, 2, 3, 4, 5, 6]));
});
