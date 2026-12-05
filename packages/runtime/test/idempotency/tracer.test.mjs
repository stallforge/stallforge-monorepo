import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { startServer } from '../../src/http/server.mjs';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { bearerAuthenticate, capture } from '../http/helpers.mjs';
import { openStores, skipPg } from './helpers.mjs';

async function runTracer(t, store, label) {
  let hits = 0;
  const log = capture();
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    authenticate: bearerAuthenticate,
    logger: log.logger,
    idempotency: createIdempotency({ store, scope: () => ({ tenant: 't1', store: 's1' }) }),
  });
  layer.register(
    defineRoute({
      method: 'POST',
      path: '/api/orders',
      stages: STAGES,
      policy: { authenticated: true },
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['sku'],
          properties: { sku: { type: 'string' } },
        },
      },
      handler: async (ctx) => {
        hits += 1;
        return { status: 201, body: { sku: ctx.body.sku, n: hits } };
      },
    }),
  );
  const { server, port } = await startServer({ layer, port: 0 });
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const post = (key, body) =>
    fetch(`http://127.0.0.1:${port}/api/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer staff',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    });
  const first = await post('k1', { sku: 'a' });
  assert.equal(first.status, 201, label);
  assert.deepEqual(await first.json(), { sku: 'a', n: 1 });
  const replay = await post('k1', { sku: 'a' });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(await replay.json(), { sku: 'a', n: 1 });
  assert.equal(hits, 1);
  const reuse = await post('k1', { sku: 'b' });
  assert.equal(reuse.status, 422);
  assert.equal((await reuse.json()).error.code, 'idempotency_key_reuse');
  const missing = await fetch(`http://127.0.0.1:${port}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer staff' },
    body: JSON.stringify({ sku: 'a' }),
  });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error.code, 'idempotency_key_missing');
}

test('sqlite: idempotent POST replays through a real socket', async (t) => {
  const stores = await openStores(t);
  await runTracer(t, stores[0].store, 'sqlite');
});

test('postgres: idempotent POST replays through a real socket', { skip: skipPg }, async (t) => {
  const store = (await openStores(t)).find((s) => s.name === 'postgres')?.store;
  assert.ok(store);
  await runTracer(t, store, 'postgres');
});
