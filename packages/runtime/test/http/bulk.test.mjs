import assert from 'node:assert/strict';
import test from 'node:test';
import { createBulkRoutes } from '../../src/http/bulk.routes.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { openSqliteStore } from '../idempotency/helpers.mjs';
import { as, call, makeLayer } from './helpers.mjs';

const anyBody = { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } } };
const scope = { tenant: 't1', store: 's1' };

async function open(t) {
  const store = await openSqliteStore(t);
  const calls = { create: 0, update: 0, delete: 0, echo: [] };
  let failAt = null;
  const write = { permission: 'demo:write' };
  const routes = [
    defineRoute({
      method: 'POST',
      path: '/plugins/demo/items',
      stages: STAGES,
      policy: write,
      schema: { body: anyBody },
      handler: async (ctx) => {
        calls.create += 1;
        if (failAt !== null && ctx.body.name === failAt) {
          failAt = null;
          throw new Error('boom');
        }
        return { status: 201, body: { id: `i${calls.create}` } };
      },
    }),
    defineRoute({
      method: 'PUT',
      path: '/plugins/demo/items/:id',
      stages: STAGES,
      policy: write,
      schema: { body: anyBody },
      handler: async (ctx) => {
        calls.update += 1;
        return { body: { id: ctx.params.id } };
      },
    }),
    defineRoute({
      method: 'DELETE',
      path: '/plugins/demo/items/:id',
      stages: STAGES,
      policy: write,
      handler: async () => {
        calls.delete += 1;
        return { status: 204 };
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugins/demo/echo',
      stages: STAGES,
      policy: write,
      schema: { body: anyBody },
      handler: async (ctx) => {
        calls.echo.push({ headers: ctx.headers, key: ctx.idempotencyKey, requestId: ctx.requestId });
        return { status: 201, body: {} };
      },
    }),
  ];
  const holder = {};
  const bulk = createBulkRoutes(() => ({ dispatch: (request, env) => holder.layer.fetch(request, env) }));
  const { layer } = makeLayer([...bulk, ...routes], {
    idempotency: createIdempotency({ store, scope: () => scope }),
  });
  holder.layer = layer;
  return { layer, calls, failOn: (name) => (failAt = name) };
}

const send = (layer, body, { key = 'k1', headers = as('su'), resource = 'items' } = {}) =>
  call(layer, 'POST', `/api/batch/demo/${resource}`, {
    headers: { ...headers, ...(key === null ? {} : { 'idempotency-key': key }) },
    body,
  });

const creates = (...names) => ({ atomic: false, operations: names.map((name) => ({ op: 'create', body: { name } })) });

test('two creates run through the layer and answer 200 with one result each', async (t) => {
  const { layer, calls } = await open(t);
  const res = await send(layer, creates('a', 'b'));
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.json.results.map((r) => [r.index, r.status]),
    [
      [0, 201],
      [1, 201],
    ],
  );
  assert.deepEqual(res.json.summary, { succeeded: 2, failed: 0 });
  assert.equal(calls.create, 2);
});

test('update and delete map to PUT and DELETE on the resource path', async (t) => {
  const { layer, calls } = await open(t);
  const res = await send(layer, {
    atomic: false,
    operations: [
      { op: 'update', id: 'x1', body: { name: 'n' } },
      { op: 'delete', id: 'x2' },
    ],
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.results[0], { index: 0, status: 200, body: { id: 'x1' } });
  assert.equal(res.json.results[1].status, 204);
  assert.deepEqual([calls.update, calls.delete], [1, 1]);
});

test('the same key and body replay the stored answer and run no handler again', async (t) => {
  const { layer, calls } = await open(t);
  const first = await send(layer, creates('a', 'b'));
  const again = await send(layer, creates('a', 'b'));
  assert.equal(again.status, 200);
  assert.equal(again.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(again.json, first.json);
  assert.equal(calls.create, 2);
});

test('item keys are derived from the outer key, so a retry after a crash replays finished operations', async (t) => {
  const { layer, calls } = await open(t);
  // Index 0 finished before the crash: it ran as its own request under the derived key.
  const done = await call(layer, 'POST', '/plugins/demo/items', {
    headers: { ...as('su'), 'idempotency-key': 'k1:0' },
    body: { name: 'a' },
  });
  assert.equal(done.status, 201);
  assert.equal(calls.create, 1);
  const res = await send(layer, creates('a', 'b'));
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.results[0], { index: 0, status: 201, body: done.json });
  assert.equal(calls.create, 2, 'only index 1 ran');
});

test('a failed item makes the whole answer 207, and that answer is replayed for the same key', async (t) => {
  const { layer, calls, failOn } = await open(t);
  failOn('b');
  const first = await send(layer, creates('a', 'b'));
  assert.equal(first.status, 207);
  assert.equal(first.json.results[1].status, 500);
  assert.equal(first.json.results[1].error.code, 'internal_error');
  assert.deepEqual(first.json.summary, { succeeded: 1, failed: 1 });
  const again = await send(layer, creates('a', 'b'));
  assert.equal(again.status, 207);
  assert.equal(again.headers.get('idempotent-replayed'), 'true');
  assert.equal(calls.create, 2);
});

test('every operation is authorized by its own route policy', async (t) => {
  const { layer, calls } = await open(t);
  const res = await send(layer, creates('a', 'b'), { headers: as('staff') });
  assert.equal(res.status, 207);
  for (const item of res.json.results) {
    assert.equal(item.status, 403);
    assert.equal(item.error.code, 'forbidden');
  }
  assert.deepEqual(res.json.summary, { succeeded: 0, failed: 2 });
  assert.equal(calls.create, 0);
});

test('a mix of success and an unknown resource answers 207 with a not_found item', async (t) => {
  const { layer } = await open(t);
  const ok = await send(layer, creates('a'));
  assert.equal(ok.status, 200);
  const res = await send(
    layer,
    { atomic: false, operations: [{ op: 'delete', id: 'x1' }] },
    { resource: 'ghosts', key: 'k9' },
  );
  assert.equal(res.status, 207);
  assert.equal(res.json.results[0].status, 404);
  assert.equal(res.json.results[0].error.code, 'not_found');
});

test('limits and shape rules are refused with bad_input', async (t) => {
  const { layer, calls } = await open(t);
  const many = await send(layer, creates(...Array.from({ length: 51 }, (_, i) => `n${i}`)));
  assert.equal(many.status, 400);
  assert.equal(many.json.error.code, 'bad_input');
  const none = await send(layer, { atomic: false, operations: [] }, { key: 'k2' });
  assert.equal(none.status, 400);

  const omitted = await send(layer, { operations: [{ op: 'create', body: {} }] }, { key: 'k3' });
  assert.equal(omitted.status, 400);
  assert.equal(omitted.json.error.details.reason, 'atomic_unsupported');
  const atomic = await send(layer, { atomic: true, operations: [{ op: 'create', body: {} }] }, { key: 'k4' });
  assert.equal(atomic.status, 400);
  assert.equal(atomic.json.error.details.reason, 'atomic_unsupported');

  const withId = await send(layer, { atomic: false, operations: [{ op: 'create', id: 'x', body: {} }] }, { key: 'k5' });
  assert.equal(withId.status, 400);
  assert.equal(withId.json.error.details.index, 0);
  const noBody = await send(layer, { atomic: false, operations: [{ op: 'update', id: 'x' }] }, { key: 'k6' });
  assert.equal(noBody.status, 400);
  const deleteBody = await send(
    layer,
    { atomic: false, operations: [{ op: 'delete', id: 'x', body: {} }] },
    { key: 'k7' },
  );
  assert.equal(deleteBody.status, 400);
  const badOp = await send(layer, { atomic: false, operations: [{ op: 'patch', id: 'x', body: {} }] }, { key: 'k8' });
  assert.equal(badOp.status, 400);

  const missing = await send(layer, creates('a'), { key: null });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.error.code, 'idempotency_key_missing');
  const long = await send(layer, creates('a'), { key: 'k'.repeat(201) });
  assert.equal(long.status, 400);
  assert.equal(calls.create, 0);
});

test('only the listed headers are forwarded and each operation gets a derived key and request id', async (t) => {
  const { layer, calls } = await open(t);
  const res = await send(
    layer,
    { atomic: false, operations: [{ op: 'create', body: { name: 'a' } }] },
    {
      headers: {
        ...as('su'),
        'x-publishable-key': 'pk_secret',
        'x-forwarded-for': '198.51.100.1',
        'x-store-id': 's1',
        'api-version': '0',
      },
      resource: 'echo',
    },
  );
  assert.equal(res.status, 200);
  const [seen] = calls.echo;
  assert.equal(seen.headers.authorization, 'Bearer su');
  assert.equal(seen.headers['x-store-id'], 's1');
  assert.equal(seen.headers['api-version'], '0');
  assert.equal(seen.headers['x-publishable-key'], undefined);
  assert.equal(seen.headers['x-forwarded-for'], undefined);
  assert.equal(seen.key, 'k1:0');
  assert.match(seen.requestId, /\.0$/);
});

test('a caller with no credentials is refused before any operation runs', async (t) => {
  const { layer, calls } = await open(t);
  const res = await send(layer, creates('a'), { headers: {} });
  assert.ok([401, 403].includes(res.status));
  assert.equal(calls.create, 0);
});
