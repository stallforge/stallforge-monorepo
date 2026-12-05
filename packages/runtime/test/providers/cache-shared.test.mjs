import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { createSharedCache } from '../../src/providers/cache-shared.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../outbox/helpers.mjs';

test('shared cache applies default ttl on sqlite without publishing', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const store = await openSqliteStore(t);
  const cache = createMemoryCache({ clock: () => now });
  const shared = createSharedCache({
    cache,
    store,
    clock: () => new Date(now),
    defaultTtlSeconds: 5,
  });
  await shared.set({ key: 'a', value: 1 });
  assert.equal((await shared.get({ key: 'a' })).value, 1);
  now += 6_000;
  assert.equal((await shared.get({ key: 'a' })).found, false);
  await shared.delete({ key: 'a' });
  assert.equal(await store.get('SELECT COUNT(*) AS n FROM cache_invalidations').then((r) => Number(r.n)), 0);
});

test('postgres delete in one instance reaches another after poll', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const a = createSharedCache({
    cache: createMemoryCache(),
    store,
    instanceId: 'a',
  });
  const b = createSharedCache({
    cache: createMemoryCache(),
    store,
    instanceId: 'b',
  });
  await a.set({ key: 'k', value: 1, ttl_seconds: 60 });
  await b.set({ key: 'k', value: 1, ttl_seconds: 60 });
  await a.delete({ key: 'k' });
  assert.equal((await a.get({ key: 'k' })).found, false);
  assert.equal((await b.get({ key: 'k' })).value, 1);
  await b.poll();
  assert.equal((await b.get({ key: 'k' })).found, false);
});
