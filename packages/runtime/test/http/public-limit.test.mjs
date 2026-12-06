import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicLimiter, limitBucketKey } from '../../src/http/public-limit.mjs';

test('token bucket refuses after capacity and refills', () => {
  let now = 0;
  const limiter = createPublicLimiter({ capacity: 60, perSecond: 10, clock: () => now });
  const route = { id: 'GET /p', rateLimit: undefined };
  for (let i = 0; i < 60; i += 1) assert.equal(limiter.check({ route, ip: '1.1.1.1' }).allowed, true);
  const blocked = limiter.check({ route, ip: '1.1.1.1' });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  now += 200;
  assert.equal(limiter.check({ route, ip: '1.1.1.1' }).allowed, true);
  assert.equal(limiter.check({ route, ip: '2.2.2.2' }).allowed, true);
  assert.equal(limiter.check({ route, ip: '1.1.1.1', scope: { tenant: 't2', store: 's1' } }).allowed, true);
});

test('route-specific limit and maxKeys eviction', () => {
  const now = 0;
  const limiter = createPublicLimiter({ capacity: 2, perSecond: 1, maxKeys: 3, clock: () => now });
  const own = { id: 'GET /own', rateLimit: { capacity: 1, per_second: 1 } };
  assert.equal(limiter.check({ route: own, ip: '1.1.1.1' }).allowed, true);
  assert.equal(limiter.check({ route: own, ip: '1.1.1.1' }).allowed, false);
  for (let i = 0; i < 100_000; i += 1) limiter.check({ route: { id: 'GET /p' }, ip: `10.0.0.${i % 250}.${i}` });
  assert.ok(limiter.size() <= 3);
});

test('publishable checks are per key and per IP and include tenant and store', () => {
  const now = 0;
  const limiter = createPublicLimiter({ clock: () => now });
  const route = { id: 'checkout:place', idempotency: 'required' };
  const scopeA = { tenant: 't1', store: 's1' };
  const scopeB = { tenant: 't1', store: 's2' };
  assert.equal(limiter.check({ route, ip: '1.1.1.1', scope: scopeA, keyId: 'k1' }).allowed, true);
  assert.equal(limiter.check({ route, ip: '1.1.1.1', scope: scopeA, keyId: 'k1' }).allowed, false);
  assert.equal(
    limiter.check({ route, ip: '1.1.1.1', scope: scopeB, keyId: 'k2' }).allowed,
    true,
    'a second store does not share the first store bucket',
  );
  assert.equal(limitBucketKey({ tenant: 't1', store: 's1', kind: 'ip', id: '1.1.1.1' }).includes('t1:s1:'), true);
  assert.notEqual(
    limitBucketKey({ tenant: 't1', store: 's1', kind: 'key', id: 'k1' }),
    limitBucketKey({ tenant: 't1', store: 's2', kind: 'key', id: 'k1' }),
  );
});

test('publishable default allows ten per second then refuses the eleventh', () => {
  const now = 0;
  const limiter = createPublicLimiter({ clock: () => now });
  const route = { id: 'catalog:list' };
  const scope = { tenant: 't1', store: 's1' };
  for (let i = 0; i < 10; i += 1) {
    assert.equal(limiter.check({ route, ip: '9.9.9.9', scope, keyId: 'pk1' }).allowed, true);
  }
  const blocked = limiter.check({ route, ip: '9.9.9.9', scope, keyId: 'pk1' });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
});
