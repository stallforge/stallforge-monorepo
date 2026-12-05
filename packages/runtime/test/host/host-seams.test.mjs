import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createOutbox } from '../../src/outbox/outbox.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

test('createHostAreas without new options still constructs', async (t) => {
  const store = await openSqliteStore(t);
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const host = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: () => ({ capabilities: [] }),
      isActive: () => false,
      claimants: () => [],
    },
    log: silentLogger,
  });
  assert.ok(host.events);
  assert.ok(host.jobs);
  host.close();
});

test('outbox option queues emits', async (t) => {
  const store = await openSqliteStore(t);
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const outbox = createOutbox({ store });
  const host = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: () => ({
        capabilities: ['events:emit'],
        events: { emits: ['payment.status_changed'] },
      }),
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLogger,
    outbox,
    scope: () => ({ tenant: 't1', store: 's1' }),
  });
  const result = await host.invoke('shop', 'events.emit', [
    'payment.status_changed',
    { session_id: 's1', status: 'captured' },
  ]);
  assert.equal(result.queued, true);
  assert.ok(result.event_id);
  host.close();
});

test('areas option routes SDK methods and unavailable without it', async (t) => {
  const store = await openSqliteStore(t);
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const loader = {
    call: async () => null,
    manifestOf: () => ({ capabilities: ['numbers:use'] }),
    isActive: () => true,
    claimants: () => [],
  };
  const plain = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader,
    log: silentLogger,
  });
  await assert.rejects(
    () => plain.invoke('shop', 'numbers.allocate', [{ series: 'invoice', document_id: 'd1' }]),
    (error) => error.code === 'unavailable',
  );
  plain.close();

  const withArea = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader,
    log: silentLogger,
    areas: {
      numbers: {
        call: async (_plugin, method, args) => ({ method, args }),
      },
    },
  });
  const out = await withArea.invoke('shop', 'numbers.allocate', [{ series: 'invoice', document_id: 'd1' }]);
  assert.equal(out.method, 'allocate');
  withArea.close();
});

test('createHostAreas audit records carry tenant and store from the scope supplier', async (t) => {
  const store = await openSqliteStore(t);
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const host = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: () => ({ capabilities: ['audit:write'] }),
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLogger,
    scope: () => ({ tenant: 'tenant-a', store: 'store-a' }),
  });
  await host.invoke('shop', 'audit.record', [{ action: 'paid', details: { n: 1 } }]);
  const row = await store.get('SELECT tenant_id, store_id, action FROM audit_log ORDER BY occurred_at DESC LIMIT 1');
  assert.equal(row.tenant_id, 'tenant-a');
  assert.equal(row.store_id, 'store-a');
  host.close();
});
