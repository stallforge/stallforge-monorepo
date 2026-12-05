import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { makeClock } from '../rbac/helpers.mjs';

test('values are copied in and out; missing, deleted and expired keys read as absent', async () => {
  const clock = makeClock();
  const cache = createMemoryCache({ clock: clock.now });
  const value = { n: 1, nested: { list: [1] } };
  assert.deepEqual(await cache.set({ key: 'a', value }), { stored: true });
  value.nested.list.push(2);
  const got = await cache.get({ key: 'a' });
  assert.deepEqual(got, { found: true, value: { n: 1, nested: { list: [1] } } });
  got.value.n = 9;
  assert.equal((await cache.get({ key: 'a' })).value.n, 1);
  assert.deepEqual(await cache.get({ key: 'none' }), { found: false, value: null });
  await cache.set({ key: 'ttl', value: 1, ttl_seconds: 5 });
  clock.advance(5001);
  assert.deepEqual(await cache.get({ key: 'ttl' }), { found: false, value: null });
  assert.deepEqual(
    [await cache.delete({ key: 'a' }), await cache.delete({ key: 'a' })],
    [{ deleted: true }, { deleted: false }],
  );
});

test('the byte budget holds: the least recently used entries go first and a read protects an entry', async () => {
  const cache = createMemoryCache({ maxBytes: 4096, maxValueBytes: 1024 });
  for (let i = 0; i < 10; i += 1) await cache.set({ key: `k${i}`, value: 'x'.repeat(100) });
  await cache.get({ key: 'k0' });
  for (let i = 10; i < 18; i += 1) await cache.set({ key: `k${i}`, value: 'x'.repeat(100) });
  assert.equal((await cache.get({ key: 'k0' })).found, true);
  assert.equal((await cache.get({ key: 'k1' })).found, false);
  assert.equal((await cache.get({ key: 'k17' })).found, true);
  const stats = cache.stats();
  assert.ok(stats.bytes <= stats.maxBytes && stats.evictions >= 1);
});

test('oversize and malformed input fail with the slot codes; clear removes by prefix or all; sweep drops the expired', async () => {
  const clock = makeClock();
  const cache = createMemoryCache({ maxBytes: 4096, maxValueBytes: 1024, clock: clock.now });
  await assert.rejects(
    cache.set({ key: 'big', value: 'x'.repeat(2000) }),
    (error) => error.code === 'payload_too_large',
  );
  for (const call of [
    () => cache.get({ key: '' }),
    () => cache.set({ key: 'x'.repeat(201), value: 1 }),
    () => cache.set({ key: 'k', value: 1, ttl_seconds: 0 }),
    () => cache.set({ key: 'k', value: undefined }),
  ]) {
    await assert.rejects(call(), (error) => error.code === 'bad_input');
  }
  for (const key of ['p:1', 'p:2', 'q:1']) await cache.set({ key, value: 1 });
  assert.deepEqual(await cache.clear({ prefix: 'p:' }), { removed: 2 });
  assert.equal((await cache.get({ key: 'q:1' })).found, true);
  await cache.set({ key: 'soon', value: 1, ttl_seconds: 1 });
  clock.advance(1001);
  assert.equal(cache.sweep(), 1);
  assert.deepEqual(await cache.clear(), { removed: 1 });
  assert.throws(() => createMemoryCache({ maxBytes: 10 }), RangeError);
});
