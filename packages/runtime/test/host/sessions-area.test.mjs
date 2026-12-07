import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createCustomerSessionStore } from '../../src/auth/customer-sessions.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { createSessionsArea } from '../../src/host/sessions.mjs';
import { createServices } from '../../src/kernel/services.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

async function seedTenantAndStore(store, tenant = 't1', shop = 's1') {
  const now = '2026-01-01T00:00:00.000Z';
  await store.transaction(async (tx) => {
    await tx.run('INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?)', [
      tenant,
      tenant,
      'active',
      null,
      now,
    ]);
    await tx.run(
      'INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [shop, tenant, shop, 'active', null, now],
    );
  });
}

test('sessions area validates scope, input and capability, and audits without tokens or cookies', async (t) => {
  const store = await openSqliteStore(t);
  await seedTenantAndStore(store);
  const now = new Date('2026-06-01T00:00:00.000Z');
  const audit = createAudit({ store, clock: () => now });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const customerSessions = createCustomerSessionStore({ store, clock: () => now });

  let currentScope = { tenant: 't1', store: 's1' };
  const sessionsArea = createSessionsArea({
    sessions: customerSessions,
    audit,
    scope: () => currentScope,
  });

  const host = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: (name) =>
        name === 'accounts' ? { capabilities: ['sessions:customer'] } : name === 'plain' ? { capabilities: [] } : null,
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLogger,
    scope: () => currentScope,
    areas: { sessions: sessionsArea },
  });
  t.after(() => host.close());

  const issued = await host.invoke('accounts', 'sessions.issue_customer', [{ customer_id: 'cust_1' }]);
  assert.ok(issued.session_id.length > 0);
  assert.ok(issued.set_cookie.startsWith('sf_sid=sfc_'));
  assert.ok(issued.set_cookie.includes('SameSite=Lax; Max-Age=2592000; Secure'));
  assert.equal(issued.expires_at, '2026-07-01T00:00:00.000Z');

  const issuedCustom = await host.invoke('accounts', 'sessions.issue_customer', [
    { customer_id: 'cust_1', ttl_seconds: 600 },
  ]);
  assert.ok(issuedCustom.set_cookie.includes('Max-Age=600'));

  const revoked = await host.invoke('accounts', 'sessions.revoke_customer', [
    { customer_id: 'cust_1', except_session_id: issued.session_id },
  ]);
  assert.equal(revoked.revoked, 1);
  assert.equal(revoked.clear_cookie, 'sf_sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure');

  const revokedOne = await host.invoke('accounts', 'sessions.revoke_customer', [{ session_id: issued.session_id }]);
  assert.equal(revokedOne.revoked, 1);

  // Input validation rules.
  for (const [method, input] of [
    ['issue_customer', {}],
    ['issue_customer', { customer_id: '' }],
    ['issue_customer', { customer_id: 'bad space' }],
    ['issue_customer', { customer_id: 'cust_1', ttl_seconds: 299 }],
    ['issue_customer', { customer_id: 'cust_1', ttl_seconds: 2_592_001 }],
    ['issue_customer', { customer_id: 'cust_1', ttl_seconds: 300.5 }],
    ['issue_customer', { customer_id: 'cust_1', extra: 1 }],
    ['revoke_customer', {}],
    ['revoke_customer', { session_id: issued.session_id, customer_id: 'cust_1' }],
    ['revoke_customer', { session_id: issued.session_id, except_session_id: 'other' }],
    ['revoke_customer', { customer_id: 'cust_1', extra: 1 }],
  ]) {
    await assert.rejects(
      () => sessionsArea.call('accounts', method, [input]),
      (err) => err.code === 'bad_input',
      `${method} ${JSON.stringify(input)}`,
    );
  }

  await assert.rejects(
    () => sessionsArea.call('accounts', 'nope', [{}]),
    (err) => err.code === 'unknown_method',
  );

  // Outside a store scope fails with precondition_failed.
  for (const badScope of [
    { tenant: null, store: null },
    { tenant: 't1', store: null },
    { tenant: 'platform', store: 'platform' },
  ]) {
    currentScope = badScope;
    await assert.rejects(
      () => host.invoke('accounts', 'sessions.issue_customer', [{ customer_id: 'cust_1' }]),
      (err) => err.code === 'precondition_failed',
    );
    await assert.rejects(
      () => host.invoke('accounts', 'sessions.revoke_customer', [{ session_id: issued.session_id }]),
      (err) => err.code === 'precondition_failed',
    );
  }
  currentScope = { tenant: 't1', store: 's1' };

  // Capability denied when sessions:customer is absent.
  await assert.rejects(
    () => host.invoke('plain', 'sessions.issue_customer', [{ customer_id: 'cust_1' }]),
    (err) => err.code === 'capability_denied',
  );
  await assert.rejects(
    () => host.invoke('plain', 'sessions.revoke_customer', [{ session_id: issued.session_id }]),
    (err) => err.code === 'capability_denied',
  );

  // Audit entries contain session_id and never raw token or cookie.
  const rows = await audit.list({});
  const issuedAudit = rows.filter((r) => r.action === 'plugin.sessions.customer_issued');
  const revokedAudit = rows.filter((r) => r.action === 'plugin.sessions.customer_revoked');
  assert.equal(issuedAudit.length, 2);
  assert.equal(revokedAudit.length, 2);
  const serialized = JSON.stringify([...issuedAudit, ...revokedAudit]);
  assert.ok(serialized.includes(issued.session_id));
  assert.ok(!serialized.includes('sfc_'));
  assert.ok(!serialized.includes('sf_sid='));
});

test('createServices exposes customerSessions, sessions area, and housekeeping.customerSessionsPurge', async (t) => {
  const store = await openSqliteStore(t);
  await seedTenantAndStore(store);
  let now = new Date('2026-06-01T00:00:00.000Z');
  const gate = createWriteGate({ drainMs: 500 });
  const services = createServices({ store, config: {}, gate, clock: () => now });
  assert.ok(services.customerSessions);
  assert.ok(services.hostOptions.areas.sessions);
  assert.equal(typeof services.housekeeping.customerSessionsPurge, 'function');

  await services.customerSessions.issue({ tenant: 't1', store: 's1', customerId: 'c1', ttlSeconds: 300 });
  now = new Date('2026-06-01T00:10:00.000Z');
  assert.equal(await services.housekeeping.customerSessionsPurge(), 0);
  now = new Date('2026-07-02T00:00:00.000Z');
  assert.equal(await services.housekeeping.customerSessionsPurge(), 1);
});
