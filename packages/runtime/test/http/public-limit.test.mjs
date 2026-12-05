import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicLimiter } from '../../src/http/public-limit.mjs';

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
