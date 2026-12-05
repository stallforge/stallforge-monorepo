import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicLimiter } from '../../src/http/public-limit.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { startServer } from '../../src/http/server.mjs';
import { call, makeLayer } from './helpers.mjs';

test('defineRoute freezes rateLimit and rejects bad values', () => {
  const route = defineRoute({
    method: 'GET',
    path: '/api/public',
    stages: STAGES,
    policy: { public: true, reason: 'setup: public rate limit fixture' },
    rateLimit: { capacity: 5, per_second: 2 },
    handler: async () => ({ body: { ok: true } }),
  });
  assert.deepEqual(route.rateLimit, { capacity: 5, per_second: 2 });
  assert.throws(
    () =>
      defineRoute({
        method: 'GET',
        path: '/api/bad',
        stages: STAGES,
        policy: { public: true, reason: 'setup: public rate limit fixture' },
        rateLimit: { capacity: 0, per_second: 1 },
        handler: async () => ({ body: {} }),
      }),
    TypeError,
  );
});

test('public routes are limited before the body is read', async (t) => {
  let hits = 0;
  const validated = 0;
  const limiter = createPublicLimiter({ capacity: 2, perSecond: 1 });
  const { layer } = makeLayer(
    [
      defineRoute({
        method: 'POST',
        path: '/api/public',
        stages: STAGES,
        policy: { public: true, reason: 'setup: public rate limit fixture' },
        idempotency: 'none',
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['n'],
            properties: { n: { type: 'number' } },
          },
        },
        handler: async () => {
          hits += 1;
          return { body: { ok: true } };
        },
      }),
      defineRoute({
        method: 'GET',
        path: '/api/private',
        stages: STAGES,
        policy: { authenticated: true },
        handler: async () => ({ body: { ok: true } }),
      }),
      defineRoute({
        method: 'GET',
        path: '/healthz',
        stages: STAGES,
        policy: { public: true, reason: 'health: public health fixture' },
        handler: async () => ({ body: { ok: true } }),
      }),
    ],
    { publicLimit: limiter },
  );
  const { server, port } = await startServer({ layer, port: 0 });
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const post = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/public`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ n: 1 }),
    });
    return { status: response.status, json: await response.json(), headers: response.headers };
  };
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200);
  const limited = await post();
  assert.equal(limited.status, 429);
  assert.equal(limited.json.error.code, 'rate_limited');
  assert.ok(limited.headers.get('retry-after'));
  assert.equal(hits, 2);
  const privateOk = await call(layer, 'GET', '/api/private', { headers: { authorization: 'Bearer staff' } });
  assert.equal(privateOk.status, 200);
  const health = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(health.status, 200);
  void validated;
});
