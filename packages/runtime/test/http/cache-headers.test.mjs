import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { createResponseCache } from '../../src/http/response-cache.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { hasCredentials, unionVary, variesOnRequest, varyTokens } from '../../src/http/vary.mjs';
import { buildRoutes } from '../../src/loader/routes.mjs';
import { call, makeLayer } from './helpers.mjs';

const ORIGIN = 'https://shop.test';
const gate = {
  prepare: async () => ({
    tenant: 't1',
    store: 's1',
    headers: { 'access-control-allow-origin': ORIGIN, vary: 'Origin' },
  }),
  preflight: async () => ({ status: 204, headers: {}, tenant: 't1', store: 's1' }),
};
const manifest = {
  name: 'demo',
  type: 'example',
  routes: [
    {
      method: 'GET',
      path: '/things',
      handler: 'listThings',
      policy: 'publishable',
      cache: { ttl_seconds: 60, invalidated_by: ['demo.changed'] },
    },
    { method: 'GET', path: '/plain', handler: 'plain', policy: 'publishable' },
  ],
};

function open(t, answer) {
  const memory = createMemoryCache();
  t.after(() => memory.clear({}));
  const responseCache = createResponseCache({ cache: memory });
  const counts = { listThings: 0, plain: 0 };
  const routes = buildRoutes(
    manifest,
    async (_plugin, handler, request) => {
      counts[handler] += 1;
      return answer(handler, request, counts[handler]);
    },
    ['system'],
    { gate, responseCache },
  );
  const publicRoutes = routes.filter((route) => route.method === 'GET');
  const { layer } = makeLayer(publicRoutes);
  return { layer, counts, responseCache };
}

const ok = () => ({ status: 200, body: { ok: true } });
const get = (layer, path, headers = {}) => call(layer, 'GET', path, { headers: { origin: ORIGIN, ...headers } });
const varyOf = (res) => varyTokens({ vary: res.headers.get('vary') ?? '' });

test('a cached 200 without credentials is public with a tag and a vary list', async (t) => {
  const { layer } = open(t, ok);
  const res = await get(layer, '/plugins/demo/things');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=0, s-maxage=60');
  assert.equal(res.headers.get('cache-tag'), 'demo:listThings');
  assert.deepEqual(varyOf(res).sort(), ['origin', 'x-publishable-key']);
  const hit = await get(layer, '/plugins/demo/things');
  assert.equal(hit.headers.get('x-cache'), 'hit');
  assert.equal(hit.headers.get('cache-control'), 'public, max-age=0, s-maxage=60', 'a hit gets the same header');
});

test('a request with a Cookie or Authorization header is no-store and carries no tag', async (t) => {
  const { layer } = open(t, ok);
  await get(layer, '/plugins/demo/things');
  for (const headers of [{ cookie: 'sf_sid=abc' }, { authorization: 'Bearer x' }]) {
    const res = await get(layer, '/plugins/demo/things', headers);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('cache-tag'), null);
  }
});

test('an answer that is not a 200 is no-store', async (t) => {
  const { layer } = open(t, () => ({ status: 404, body: { error: { code: 'not_found', message: 'x' } } }));
  const res = await get(layer, '/plugins/demo/things');
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('cache-tag'), null);
});

test('a handler vary is merged with the gate vary instead of being replaced', async (t) => {
  const { layer } = open(t, (handler) => ({
    status: 200,
    headers: handler === 'plain' ? { vary: 'Accept-Language' } : {},
    body: {},
  }));
  const res = await get(layer, '/plugins/demo/plain');
  assert.equal(res.status, 200);
  assert.deepEqual(varyOf(res).sort(), ['accept-language', 'origin']);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('an answer that varies on a request header is not stored and not public', async (t) => {
  const { layer, counts } = open(t, () => ({ status: 200, headers: { vary: 'Accept-Language' }, body: {} }));
  const first = await get(layer, '/plugins/demo/things');
  const second = await get(layer, '/plugins/demo/things');
  assert.equal(counts.listThings, 2, 'the handler ran for both requests');
  for (const res of [first, second]) {
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('cache-tag'), null);
    assert.deepEqual(varyOf(res).sort(), ['accept-language', 'origin']);
  }
});

test('a route without cache stays no-store', async (t) => {
  const { layer } = open(t, ok);
  const res = await get(layer, '/plugins/demo/plain');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('cache-tag'), null);
});

test('a non-public route is no-store whatever the handler sets', async () => {
  const { layer } = makeLayer([
    defineRoute({
      method: 'GET',
      path: '/api/cart-like',
      stages: STAGES,
      policy: { authenticated: true },
      handler: async () => ({ headers: { 'cache-control': 'public, max-age=600' }, body: { ok: true } }),
    }),
  ]);
  const res = await call(layer, 'GET', '/api/cart-like', { headers: { authorization: 'Bearer su' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('the vary helpers compare names without case and ignore the gate tokens', () => {
  assert.deepEqual(varyTokens({ Vary: ['Origin, Accept-Language', 'X-Publishable-Key'] }), [
    'origin',
    'accept-language',
    'x-publishable-key',
  ]);
  assert.equal(unionVary({ vary: 'Origin' }, { vary: 'accept-language, ORIGIN' }, {}), 'origin, accept-language');
  assert.equal(variesOnRequest({ vary: 'Origin, X-Publishable-Key' }), false);
  assert.equal(variesOnRequest({ vary: 'Origin, Accept-Language' }), true);
  assert.equal(variesOnRequest({}), false);
  assert.equal(hasCredentials({ Cookie: 'a=b' }), true);
  assert.equal(hasCredentials({ authorization: '' }), false);
});
