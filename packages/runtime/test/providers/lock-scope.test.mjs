// Lease locks are scoped by tenant and store; platform scope keeps the old single-namespace behavior.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLeaseLocks } from '../../src/providers/lock.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

test('the same lock name in two scopes does not block; release and renew stay in scope', async (t) => {
  const store = await openSqliteStore(t);
  const locks = createLeaseLocks({ store });
  const a = { tenant: 'tenant-a', store: 'store-x' };
  const b = { tenant: 'tenant-b', store: 'store-y' };

  const first = await locks.acquire({ name: 'shared', owner: 'a', ttl_seconds: 30, scope: a });
  assert.equal(first.acquired, true);

  const other = await locks.acquire({ name: 'shared', owner: 'b', ttl_seconds: 30, scope: b });
  assert.equal(other.acquired, true);

  assert.equal((await locks.release({ name: 'shared', token: first.token, scope: b })).released, false);
  assert.equal((await locks.release({ name: 'shared', token: first.token, scope: a })).released, true);

  const again = await locks.acquire({ name: 'shared', owner: 'a2', ttl_seconds: 30, scope: a });
  assert.equal(again.acquired, true);
  assert.equal((await locks.extend({ name: 'shared', token: again.token, ttl_seconds: 30, scope: b })).extended, false);
  assert.equal((await locks.extend({ name: 'shared', token: again.token, ttl_seconds: 30, scope: a })).extended, true);
});

test('platform scope keeps a single namespace for unscoped callers', async (t) => {
  const store = await openSqliteStore(t);
  const locks = createLeaseLocks({ store });
  const first = await locks.acquire({ name: 'plat', owner: 'a', ttl_seconds: 30 });
  assert.equal(first.acquired, true);
  assert.equal((await locks.acquire({ name: 'plat', owner: 'b', ttl_seconds: 30 })).acquired, false);
  assert.equal((await locks.release({ name: 'plat', token: first.token })).released, true);
});
