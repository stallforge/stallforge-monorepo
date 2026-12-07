import assert from 'node:assert/strict';
import test from 'node:test';
import { createCustomerSessionStore } from '../../src/auth/customer-sessions.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

async function seedScopes(store) {
  const now = '2026-01-01T00:00:00.000Z';
  await store.transaction(async (tx) => {
    for (const [tenant, stores] of [
      ['t1', ['t1-s1', 't1-s2']],
      ['t2', ['t2-s1']],
    ]) {
      await tx.run('INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?)', [
        tenant,
        tenant,
        'active',
        null,
        now,
      ]);
      for (const s of stores) {
        await tx.run(
          'INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [s, tenant, s, 'active', null, now],
        );
      }
    }
  });
}

function tokenFromCookie(setCookie) {
  const match = /^sf_sid=([^;]+)/.exec(setCookie);
  assert.ok(match, `missing sf_sid in ${setCookie}`);
  return match[1];
}

test('issue persists tagged hash only, returns sf_sid SameSite=Lax cookie, and resolves strictly within tenant and store', async (t) => {
  const store = await openSqliteStore(t);
  await seedScopes(store);
  let now = new Date('2026-06-01T00:00:00.000Z');
  const sessions = createCustomerSessionStore({ store, clock: () => now });

  const issued = await sessions.issue({
    tenant: 't1',
    store: 't1-s1',
    customerId: 'cust_1',
    ttlSeconds: 3600,
  });
  const token = tokenFromCookie(issued.setCookie);
  const secret = token.split('.')[1];
  assert.equal(issued.setCookie, `sf_sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600; Secure`);
  assert.equal(issued.expiresAt, '2026-06-01T01:00:00.000Z');

  const row = await store.get('SELECT * FROM customer_sessions WHERE id = ?', [issued.id]);
  assert.ok(row);
  assert.ok(row.secret_hash.startsWith('sha256:'));
  assert.ok(!JSON.stringify(row).includes(secret));
  assert.ok(!JSON.stringify(row).includes(token));

  assert.deepEqual(await sessions.resolve({ tenant: 't1', store: 't1-s1', token }), {
    type: 'customer',
    id: 'cust_1',
    sessionId: issued.id,
    scope: { tenant_id: 't1', store_id: 't1-s1' },
  });
  assert.deepEqual(
    await sessions.authenticate({ headers: { cookie: `other=1; sf_sid=${token}` }, tenant: 't1', store: 't1-s1' }),
    {
      type: 'customer',
      id: 'cust_1',
      sessionId: issued.id,
      scope: { tenant_id: 't1', store_id: 't1-s1' },
    },
  );

  // Cross-store and cross-tenant tokens must not resolve.
  assert.equal(await sessions.resolve({ tenant: 't1', store: 't1-s2', token }), null);
  assert.equal(await sessions.resolve({ tenant: 't2', store: 't2-s1', token }), null);

  // Bad tokens and empty cookies return null without throwing.
  assert.equal(await sessions.resolve({ tenant: 't1', store: 't1-s1', token: `sfc_${issued.id}.wrong` }), null);
  assert.equal(await sessions.resolve({ tenant: 't1', store: 't1-s1', token: 'sfc_missing.secret' }), null);
  assert.equal(await sessions.resolve({ tenant: 't1', store: 't1-s1', token: 'not-a-token' }), null);
  assert.equal(await sessions.authenticate({ headers: {}, tenant: 't1', store: 't1-s1' }), null);
  assert.equal(await sessions.authenticate({ headers: { cookie: '' }, tenant: 't1', store: 't1-s1' }), null);
  assert.equal(await sessions.authenticate({ headers: { cookie: 'sf_sid=bad' }, tenant: 't1', store: 't1-s1' }), null);

  // Expired session returns null.
  now = new Date('2026-06-01T01:00:00.000Z');
  assert.equal(await sessions.resolve({ tenant: 't1', store: 't1-s1', token }), null);
});

test('revokeSession, revokeCustomer with exceptSessionId, and per-scope purge', async (t) => {
  const store = await openSqliteStore(t);
  await seedScopes(store);
  let now = new Date('2026-06-01T00:00:00.000Z');
  const sessions = createCustomerSessionStore({ store, clock: () => now, secure: false });

  const s1 = await sessions.issue({ tenant: 't1', store: 't1-s1', customerId: 'cust_1', ttlSeconds: 86_400 * 30 });
  const s2 = await sessions.issue({ tenant: 't1', store: 't1-s1', customerId: 'cust_1', ttlSeconds: 86_400 * 30 });
  const s3 = await sessions.issue({ tenant: 't1', store: 't1-s1', customerId: 'cust_1', ttlSeconds: 86_400 * 30 });
  const otherStore = await sessions.issue({ tenant: 't1', store: 't1-s2', customerId: 'cust_1', ttlSeconds: 3600 });

  assert.equal(await sessions.revokeSession({ tenant: 't1', store: 't1-s1', sessionId: s1.id }), 1);
  assert.equal(await sessions.revokeSession({ tenant: 't1', store: 't1-s1', sessionId: s1.id }), 0);
  assert.equal(await sessions.resolve({ tenant: 't1', store: 't1-s1', token: tokenFromCookie(s1.setCookie) }), null);

  const revokedCount = await sessions.revokeCustomer({
    tenant: 't1',
    store: 't1-s1',
    customerId: 'cust_1',
    exceptSessionId: s3.id,
  });
  assert.equal(revokedCount, 1);
  assert.equal(await sessions.resolve({ tenant: 't1', store: 't1-s1', token: tokenFromCookie(s2.setCookie) }), null);
  assert.ok(await sessions.resolve({ tenant: 't1', store: 't1-s1', token: tokenFromCookie(s3.setCookie) }));
  assert.ok(await sessions.resolve({ tenant: 't1', store: 't1-s2', token: tokenFromCookie(otherStore.setCookie) }));
  assert.equal(sessions.clearCookie(), 'sf_sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');

  // After 2 hours: s1 and s2 were revoked < 7d ago, while otherStore in t1-s2 is expired.
  now = new Date('2026-06-01T02:00:00.000Z');
  assert.equal(await sessions.purge({ tenant: 't1', store: 't1-s1' }), 0);
  assert.equal(await sessions.purge({ tenant: 't1', store: 't1-s2' }), 1);

  // After 8 days: s1 and s2 revoked > 7d ago are purged; s3 remains live.
  now = new Date('2026-06-09T00:00:00.000Z');
  assert.equal(await sessions.purge({ tenant: 't1', store: 't1-s1' }), 2);
  assert.ok(await sessions.resolve({ tenant: 't1', store: 't1-s1', token: tokenFromCookie(s3.setCookie) }));
});

test('a keep window holds expired and revoked customer sessions before purging them', async (t) => {
  const store = await openSqliteStore(t);
  await seedScopes(store);
  let now = new Date('2026-06-01T00:00:00.000Z');
  const day = 86_400_000;
  const sessions = createCustomerSessionStore({ store, clock: () => now, secure: false, keepMs: 30 * day });
  const scope = { tenant: 't1', store: 't1-s1' };
  await sessions.issue({ ...scope, customerId: 'cust_1', ttlSeconds: 3600 });
  const revoked = await sessions.issue({ ...scope, customerId: 'cust_1', ttlSeconds: 86_400 * 90 });
  await sessions.revokeSession({ ...scope, sessionId: revoked.id });
  now = new Date(now.getTime() + 29 * day);
  assert.equal(await sessions.purge(scope), 0, 'nothing is deleted inside the keep window');
  now = new Date(now.getTime() + 2 * day);
  assert.equal(await sessions.purge(scope), 2);
});
