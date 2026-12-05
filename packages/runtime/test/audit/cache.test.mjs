import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { createSharedCache } from '../../src/providers/cache-shared.mjs';

test('cache poll applies invalidations before advancing the cursor', async () => {
  const cache = createMemoryCache();
  await cache.set({ key: 'tenant-a:store-a:item', value: { n: 1 }, ttl_seconds: 60 });
  const rows = [
    {
      id: 'inv-1',
      cache_key: 'tenant-a:store-a:item',
      kind: 'key',
      origin: 'other',
      created_at: '2026-01-01T00:00:01.000Z',
    },
  ];
  let deletes = 0;
  const store = {
    kind: 'postgres',
    async all() {
      return rows;
    },
    async run() {
      return { changes: 0 };
    },
  };
  const wrapped = {
    ...cache,
    async delete(input) {
      deletes += 1;
      if (deletes === 1) throw new Error('injected delete failure');
      return cache.delete(input);
    },
    async clear(input) {
      return cache.clear(input);
    },
  };
  const shared = createSharedCache({
    cache: wrapped,
    store,
    instanceId: 'self',
    clock: () => new Date('2026-01-01T00:00:02.000Z'),
    overlapMs: 10_000,
    log: { warn() {} },
  });

  await assert.rejects(() => shared.poll(), /injected delete failure/);
  assert.equal((await cache.get({ key: 'tenant-a:store-a:item' })).found, true);

  // A later successful poll must still apply the same invalidation.
  await shared.poll();
  assert.equal((await cache.get({ key: 'tenant-a:store-a:item' })).found, false);
});
