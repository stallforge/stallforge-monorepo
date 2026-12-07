import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { cacheKey, cachePrefix, createResponseCache } from '../../src/http/response-cache.mjs';

function clockBox(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms) {
      now += ms;
    },
  };
}

function makeCache(t, clock) {
  const memory = createMemoryCache({ clock: () => clock.now() });
  const response = createResponseCache({ cache: memory, clock: () => clock.now() });
  t.after(() => memory.clear({}));
  return response;
}

test('cache key includes tenant and store and hashes method path and sorted query', () => {
  const a = cacheKey({
    tenant: 't1',
    store: 's1',
    plugin: 'catalog',
    route: 'listStoreProducts',
    method: 'GET',
    path: '/plugins/catalog/store/products',
    query: { b: '2', a: '1' },
  });
  const b = cacheKey({
    tenant: 't1',
    store: 's1',
    plugin: 'catalog',
    route: 'listStoreProducts',
    method: 'GET',
    path: '/plugins/catalog/store/products',
    query: { a: '1', b: '2' },
  });
  const otherStore = cacheKey({
    tenant: 't1',
    store: 's2',
    plugin: 'catalog',
    route: 'listStoreProducts',
    method: 'GET',
    path: '/plugins/catalog/store/products',
    query: { a: '1', b: '2' },
  });
  assert.match(a, /^rm:t1:s1:catalog:listStoreProducts:[a-f0-9]{64}$/);
  assert.equal(a, b);
  assert.notEqual(a, otherStore);
  assert.ok(a.length <= 200);
  assert.equal(
    cachePrefix({ tenant: 't1', store: 's1', plugin: 'catalog', route: 'listStoreProducts' }),
    a.slice(0, -64),
  );
});

test('Authorization and Cookie requests bypass the cache', async (t) => {
  const clock = clockBox();
  const cache = makeCache(t, clock);
  let calls = 0;
  const handler = cache.wrap(
    async () => {
      calls += 1;
      return { status: 200, headers: {}, body: { n: calls } };
    },
    {
      plugin: 'catalog',
      route: 'list',
      path: '/plugins/catalog/store/products',
      ttl_seconds: 60,
      invalidated_by: ['catalog.changed'],
    },
  );
  const ctx = {
    method: 'GET',
    route: '/plugins/catalog/store/products',
    params: {},
    query: {},
    headers: { authorization: 'Bearer x' },
    tenant: 't1',
    store: 's1',
  };
  const first = await handler(ctx);
  const second = await handler(ctx);
  assert.equal(calls, 2);
  assert.equal(first.headers?.['x-cache'], undefined);
  assert.equal(second.headers?.['x-cache'], undefined);

  const cookieCtx = { ...ctx, headers: { cookie: 'a=1' } };
  await handler(cookieCtx);
  await handler(cookieCtx);
  assert.equal(calls, 4);
});

test('only a 200 response is stored; errors are never cached', async (t) => {
  const clock = clockBox();
  const cache = makeCache(t, clock);
  let calls = 0;
  const handler = cache.wrap(
    async () => {
      calls += 1;
      if (calls === 1) return { status: 404, headers: {}, body: { missing: true } };
      if (calls === 2) throw new Error('boom');
      return { status: 200, headers: {}, body: { ok: true } };
    },
    {
      plugin: 'catalog',
      route: 'list',
      path: '/plugins/catalog/store/products',
      ttl_seconds: 60,
      invalidated_by: ['catalog.changed'],
    },
  );
  const ctx = {
    method: 'GET',
    route: '/plugins/catalog/store/products',
    params: {},
    query: {},
    headers: {},
    tenant: 't1',
    store: 's1',
  };
  const miss404 = await handler(ctx);
  assert.equal(miss404.status, 404);
  assert.equal(miss404.headers['x-cache'], 'miss');
  await assert.rejects(() => handler(ctx), /boom/);
  const stored = await handler(ctx);
  assert.equal(stored.status, 200);
  assert.equal(stored.headers['x-cache'], 'miss');
  const hit = await handler(ctx);
  assert.equal(hit.headers['x-cache'], 'hit');
  assert.deepEqual(hit.body, { ok: true });
  assert.equal(calls, 3);
});

test('a hit returns X-Cache hit and expires after ttl_seconds', async (t) => {
  const clock = clockBox();
  const cache = makeCache(t, clock);
  let calls = 0;
  const handler = cache.wrap(
    async () => {
      calls += 1;
      return { status: 200, headers: {}, body: { n: calls } };
    },
    {
      plugin: 'catalog',
      route: 'list',
      path: '/plugins/catalog/store/products',
      ttl_seconds: 2,
      invalidated_by: ['catalog.changed'],
    },
  );
  const ctx = {
    method: 'GET',
    route: '/plugins/catalog/store/products',
    params: {},
    query: {},
    headers: {},
    tenant: 't1',
    store: 's1',
  };
  const miss = await handler(ctx);
  assert.equal(miss.headers['x-cache'], 'miss');
  const hit = await handler(ctx);
  assert.equal(hit.headers['x-cache'], 'hit');
  assert.deepEqual(hit.body, { n: 1 });
  clock.advance(2_001);
  const after = await handler(ctx);
  assert.equal(after.headers['x-cache'], 'miss');
  assert.deepEqual(after.body, { n: 2 });
  assert.equal(calls, 2);
});

test('an event for one store leaves the other store entry in place', async (t) => {
  const clock = clockBox();
  const cache = makeCache(t, clock);
  let calls = 0;
  const handler = cache.wrap(
    async (ctx) => {
      calls += 1;
      return { status: 200, headers: {}, body: { store: ctx.store, n: calls } };
    },
    {
      plugin: 'catalog',
      route: 'list',
      path: '/plugins/catalog/store/products',
      ttl_seconds: 60,
      invalidated_by: ['catalog.changed'],
    },
  );
  const base = {
    method: 'GET',
    route: '/plugins/catalog/store/products',
    params: {},
    query: {},
    headers: {},
    tenant: 't1',
  };
  await handler({ ...base, store: 's1' });
  await handler({ ...base, store: 's2' });
  assert.equal(calls, 2);
  await cache.handleEvent('catalog.changed', { tenant: 't1', store: 's1' });
  const s1 = await handler({ ...base, store: 's1' });
  const s2 = await handler({ ...base, store: 's2' });
  assert.equal(s1.headers['x-cache'], 'miss');
  assert.equal(s2.headers['x-cache'], 'hit');
  assert.deepEqual(s2.body, { store: 's2', n: 2 });
  assert.equal(calls, 3);
});

test('concurrent identical misses run the handler once', async (t) => {
  const clock = clockBox();
  const cache = makeCache(t, clock);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const handler = cache.wrap(
    async () => {
      calls += 1;
      await gate;
      return { status: 200, headers: {}, body: { n: calls } };
    },
    {
      plugin: 'catalog',
      route: 'list',
      path: '/plugins/catalog/store/products',
      ttl_seconds: 60,
      invalidated_by: ['catalog.changed'],
    },
  );
  const ctx = {
    method: 'GET',
    route: '/plugins/catalog/store/products',
    params: {},
    query: {},
    headers: {},
    tenant: 't1',
    store: 's1',
  };
  const pending = Promise.all([handler(ctx), handler(ctx), handler(ctx)]);
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  const results = await pending;
  assert.equal(calls, 1);
  for (const result of results) {
    assert.equal(result.headers['x-cache'], 'miss');
    assert.deepEqual(result.body, { n: 1 });
  }
  const hit = await handler(ctx);
  assert.equal(hit.headers['x-cache'], 'hit');
});

test('an answer that varies on a request header is not stored', async (t) => {
  const clock = clockBox();
  const cache = makeCache(t, clock);
  let calls = 0;
  const handler = cache.wrap(
    async () => {
      calls += 1;
      return { status: 200, headers: { vary: 'Accept-Language' }, body: { n: calls } };
    },
    { plugin: 'catalog', route: 'list', path: '/plugins/catalog/store/x', ttl_seconds: 60, invalidated_by: [] },
  );
  const ctx = {
    method: 'GET',
    route: '/plugins/catalog/store/x',
    params: {},
    query: {},
    headers: {},
    tenant: 't1',
    store: 's1',
  };
  await handler(ctx);
  await handler(ctx);
  assert.equal(calls, 2);

  let gateCalls = 0;
  const gateOnly = cache.wrap(
    async () => {
      gateCalls += 1;
      return { status: 200, headers: { vary: 'Origin, X-Publishable-Key' }, body: {} };
    },
    { plugin: 'catalog', route: 'gate', path: '/plugins/catalog/store/y', ttl_seconds: 60, invalidated_by: [] },
  );
  await gateOnly({ ...ctx, route: '/plugins/catalog/store/y' });
  await gateOnly({ ...ctx, route: '/plugins/catalog/store/y' });
  assert.equal(gateCalls, 1, 'the gate tokens are part of the key and do not block storing');
});

test('tagsFor lists the sorted route tags of an event and handleEvent returns them', async (t) => {
  const clock = clockBox();
  const cache = makeCache(t, clock);
  const noop = async () => ({ status: 200, headers: {}, body: {} });
  cache.wrap(noop, {
    plugin: 'catalog',
    route: 'listB',
    path: '/b',
    ttl_seconds: 60,
    invalidated_by: ['catalog.changed'],
  });
  cache.wrap(noop, {
    plugin: 'catalog',
    route: 'listA',
    path: '/a',
    ttl_seconds: 60,
    invalidated_by: ['catalog.changed', 'price.changed'],
  });
  assert.deepEqual(cache.tagsFor('catalog.changed'), ['catalog:listA', 'catalog:listB']);
  assert.deepEqual(cache.tagsFor('price.changed'), ['catalog:listA']);
  assert.deepEqual(cache.tagsFor('unknown.event'), []);
  const out = await cache.handleEvent('price.changed', { tenant: 't1', store: 's1' });
  assert.deepEqual(out.tags, ['catalog:listA']);
  assert.deepEqual(await cache.handleEvent('price.changed', {}), { cleared: 0, tags: [] });
});
