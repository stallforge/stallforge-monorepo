import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { defineRoute, isRoute } from '../../src/http/route.mjs';

const handler = async () => ({ body: {} });
const base = { method: 'GET', path: '/r/x', stages: ['system'], handler };

test('missing policy is null; the three forms are accepted', () => {
  assert.equal(defineRoute({ ...base }).policy, null);
  assert.deepEqual(defineRoute({ ...base, policy: { permission: 'orders:read' } }).policy, {
    permission: 'orders:read',
  });
  assert.deepEqual(defineRoute({ ...base, policy: { authenticated: true } }).policy, { authenticated: true });
  assert.deepEqual(
    defineRoute({ ...base, policy: { public: true, reason: 'health: probe for the container' } }).policy,
    { public: true, reason: 'health: probe for the container' },
  );
  assert.equal(isRoute(defineRoute(base)), true);
  assert.equal(isRoute({}), false);
});

test('malformed declarations throw TypeError', () => {
  const bad = [
    { ...base, method: 'HEAD' },
    { ...base, path: 'no-slash' },
    { ...base, path: '/bad/:Bad' },
    { ...base, path: '/:id/:id' },
    { ...base, stages: [] },
    { ...base, stages: ['system', 'system'] },
    { ...base, stages: ['nope'] },
    { ...base, handler: null },
    { ...base, idempotency: 'required' },
    { ...base, method: 'POST', path: '/r/p', idempotency: 'weird' },
    { ...base, policy: { permission: 'bad' } },
    { ...base, policy: { authenticated: false } },
    { ...base, policy: { public: true, reason: 'short' } },
    { ...base, policy: { public: true, reason: 'other: not an allowed prefix here' } },
    {
      ...base,
      schema: { params: { type: 'object', additionalProperties: true, properties: {} } },
    },
    {
      ...base,
      path: '/r/:id',
      schema: { params: { type: 'object', additionalProperties: false, properties: {} } },
    },
  ];
  assert.ok(bad.length >= 15);
  for (const def of bad) {
    assert.throws(() => defineRoute(def), TypeError, JSON.stringify(def));
  }
});

test('layer requires authorize and getStage; register guards and routes()', async () => {
  assert.throws(() => createRouteLayer({ getStage: () => 'system' }), /authorize/);
  assert.throws(() => createRouteLayer({ authorize: async () => true }), /getStage/);
  const layer = createRouteLayer({ getStage: () => 'system', authorize: async () => true });
  const a = defineRoute({ ...base, policy: { authenticated: true } });
  layer.register(a);
  assert.throws(() => layer.register({ method: 'GET', path: '/x' }), /defineRoute/);
  assert.throws(() => layer.register(a), /twice/);
  assert.throws(
    () =>
      layer.register(
        defineRoute({
          ...base,
          path: '/r/y',
          schema: { query: { type: 'object', additionalProperties: false, properties: {}, $data: '/x' } },
        }),
      ),
    /\$data/,
  );
  assert.deepEqual(layer.routes(), [
    { id: 'GET /r/x', method: 'GET', path: '/r/x', stages: ['system'], policy: { authenticated: true } },
  ]);
  await layer.fetch(new Request('http://localhost/r/x'));
  assert.throws(
    () => layer.register(defineRoute({ ...base, path: '/r/late', policy: { authenticated: true } })),
    /after the first request/,
  );
});
