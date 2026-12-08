import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { defineRoute, isRoute } from '../../src/http/route.mjs';
import { call, makeLayer } from './helpers.mjs';

const handler = async () => ({ body: { id: 1, secret: 'x' } });
const base = { method: 'GET', path: '/r/x', stages: ['system'], handler };
const keep = (value) => value;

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

test('static public reason is accepted; other prefixes are refused', () => {
  assert.deepEqual(
    defineRoute({
      ...base,
      policy: { public: true, reason: 'static: serves the built admin files and the page shell' },
    }).policy,
    { public: true, reason: 'static: serves the built admin files and the page shell' },
  );
  assert.throws(
    () => defineRoute({ ...base, policy: { public: true, reason: 'other: something long enough here' } }),
    TypeError,
  );
});

test('publishable is a fourth explicit policy form', () => {
  const route = defineRoute({ ...base, policy: { publishable: true }, publicFields: keep });
  assert.deepEqual(route.policy, { publishable: true });
  assert.equal(route.embed, false);
  assert.equal(route.publicFields, keep);
});

test('policy shapes that only look like publishable are refused', () => {
  const bad = [
    { publishable: false },
    { publishable: 'true' },
    { publishable: true, extra: 1 },
    { publishable: true, public: true },
    { publishable: true, permission: 'orders:read' },
  ];
  for (const policy of bad) assert.throws(() => defineRoute({ ...base, policy, publicFields: keep }), TypeError);
});

test('a publishable route needs a field filter, unless it is an embed route that returns bytes', () => {
  assert.throws(() => defineRoute({ ...base, policy: { publishable: true } }), /publicFields/);
  assert.throws(() => defineRoute({ ...base, policy: { publishable: true }, publicFields: 'id' }), /publicFields/);
  assert.equal(defineRoute({ ...base, policy: { publishable: true }, embed: true }).embed, true);
});

test('embed needs a publishable GET route', () => {
  assert.throws(() => defineRoute({ ...base, policy: { authenticated: true }, embed: true }), /embed/);
  assert.throws(
    () =>
      defineRoute({
        ...base,
        method: 'POST',
        path: '/r/p',
        policy: { publishable: true },
        publicFields: keep,
        embed: true,
      }),
    /embed/,
  );
  assert.throws(
    () => defineRoute({ ...base, policy: { publishable: true }, publicFields: keep, embed: 'yes' }),
    /embed/,
  );
});

test('publishable with a raw body is refused', () => {
  assert.throws(
    () =>
      defineRoute({
        ...base,
        method: 'POST',
        path: '/r/p',
        policy: { publishable: true },
        publicFields: keep,
        bodyMode: 'raw',
      }),
    /raw/,
  );
});

test('publicFields on a route that is not publishable is refused', () => {
  assert.throws(() => defineRoute({ ...base, policy: { authenticated: true }, publicFields: keep }), /publicFields/);
});

test('a publishable rateLimit must be an integer from 1 to 10000', () => {
  assert.deepEqual(
    defineRoute({ ...base, policy: { publishable: true }, publicFields: keep, rateLimit: 60 }).rateLimit,
    { capacity: 60, per_second: 60 },
  );
  for (const bad of [0, -1, 1.5, 10001]) {
    assert.throws(
      () => defineRoute({ ...base, policy: { publishable: true }, publicFields: keep, rateLimit: bad }),
      /rateLimit/,
    );
  }
});

test('a publishable plugin route fails closed when buildRoutes has no gate', async () => {
  const { buildRoutes } = await import('../../src/loader/routes.mjs');
  const [route] = buildRoutes(
    {
      name: 'shop',
      type: 'example',
      routes: [
        {
          method: 'GET',
          path: '/things',
          handler: 'listThings',
          policy: 'publishable',
          public_fields: 'fields.json',
        },
      ],
    },
    async () => ({ status: 200, body: { ok: true } }),
    ['system'],
    { gate: null },
  );
  const { layer } = makeLayer([route]);
  const response = await call(layer, 'GET', '/plugins/shop/things');
  assert.equal(response.status, 403);
  assert.equal(response.json?.error?.code, 'forbidden');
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

test('non-gated routes preserve credentials: false when spread through defineRoute', () => {
  const original = defineRoute({ ...base, policy: { permission: 'metrics:read' } });
  assert.equal(original.credentials, false);
  const narrowed = defineRoute({ ...original, stages: ['system', 'commerce'] });
  assert.equal(narrowed.credentials, false);
  assert.throws(() => defineRoute({ ...base, policy: { authenticated: true }, credentials: true }), /credentials/);
});
