import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createServices } from '../../src/kernel/services.mjs';
import { PLATFORM_SCOPE } from '../../src/tenancy/scope.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../outbox/helpers.mjs';

function assertMembers(services) {
  for (const name of [
    'outbox',
    'relay',
    'jobTicks',
    'queue',
    'locks',
    'sharedCache',
    'responseCache',
    'idempotency',
    'inbound',
    'numbers',
    'publicLimiter',
    'clientIp',
    'hostOptions',
    'requestScope',
    'scopeSupplier',
    'scopeResolver',
    'housekeeping',
    'instanceId',
  ])
    assert.ok(services[name] !== undefined, name);
  assert.equal(typeof services.hostOptions.allowRun, 'function');
  assert.ok(services.hostOptions.outbox);
  assert.ok(services.hostOptions.tickLock);
  assert.ok(services.hostOptions.areas?.numbers);
  assert.ok(services.hostOptions.areas?.inbound);
  assert.deepEqual(services.requestScope(), PLATFORM_SCOPE);
  for (const name of ['outboxPrune', 'idempotencyPurge', 'inboundPurge', 'jobTickPrune', 'cacheInvalidationPrune'])
    assert.equal(typeof services.housekeeping[name], 'function', name);
}

test('createServices returns the data-plane members on sqlite', async (t) => {
  const store = await openSqliteStore(t);
  const gate = createWriteGate({ drainMs: 500 });
  const services = createServices({ store, config: {}, gate, clock: () => new Date('2026-01-01T00:00:00.000Z') });
  assertMembers(services);
  assert.equal(services.hostOptions.allowRun(), true);
  const release = gate.hold('cutover');
  assert.equal(services.hostOptions.allowRun(), false);
  release();
  await services.housekeeping.outboxPrune();
  await services.housekeeping.idempotencyPurge();
  await services.housekeeping.inboundPurge();
  await services.housekeeping.jobTickPrune();
  await services.housekeeping.cacheInvalidationPrune();
});

test('createServices returns the data-plane members on postgres', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const gate = createWriteGate({ drainMs: 500 });
  const services = createServices({
    store,
    config: { cachePollMs: 250, trustedProxies: ['127.0.0.1'] },
    gate,
  });
  assertMembers(services);
  assert.equal(typeof services.clientIp, 'function');
});

async function addStore(store, tenant, shop) {
  await store.run('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)', [
    tenant,
    tenant,
    'active',
    '2026-01-01T00:00:00.000Z',
  ]);
  await store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
    shop,
    tenant,
    shop,
    'active',
    '2026-01-01T00:00:00.000Z',
  ]);
}

const purgeRows = (store) =>
  store.all("SELECT tenant_id, store_id, payload_json FROM event_outbox WHERE name = 'cache.purge_requested'");

test('a delivered event that invalidates cached routes announces one purge per store', async (t) => {
  const store = await openSqliteStore(t);
  await addStore(store, 't1', 's1');
  const delivered = [];
  const services = createServices({
    store,
    config: {},
    gate: createWriteGate({ drainMs: 500 }),
    clock: () => new Date('2026-01-01T00:00:00.000Z'),
    events: {
      deliver: async (envelope) => {
        delivered.push(envelope.name);
        return { delivered: [], failed: [] };
      },
    },
  });
  const noop = async () => ({ status: 200, body: {} });
  services.responseCache.wrap(noop, {
    plugin: 'demo',
    route: 'listThings',
    path: '/plugins/demo/things',
    ttl_seconds: 60,
    invalidated_by: ['demo.changed'],
  });
  const scope = { tenant: 't1', store: 's1' };
  await services.outbox.append(null, { name: 'demo.changed', payload: {}, source: 'demo', scope });
  await services.relay.tick();
  const rows = await purgeRows(store);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].tenant_id, rows[0].store_id], ['t1', 's1']);
  assert.deepEqual(JSON.parse(rows[0].payload_json), { tags: ['demo:listThings'], source_event: 'demo.changed' });

  await services.relay.tick();
  assert.equal((await purgeRows(store)).length, 1, 'delivering the purge event announces nothing');
  assert.ok(delivered.includes('cache.purge_requested'));
});

test('no purge is announced when delivery failed, for other events or for the platform scope', async (t) => {
  const store = await openSqliteStore(t);
  await addStore(store, 't1', 's1');
  let fail = true;
  const services = createServices({
    store,
    config: {},
    gate: createWriteGate({ drainMs: 500 }),
    clock: () => new Date('2026-01-01T00:00:00.000Z'),
    events: { deliver: async () => ({ delivered: [], failed: fail ? [{ subscriber: 'x' }] : [] }) },
  });
  services.responseCache.wrap(async () => ({ status: 200, body: {} }), {
    plugin: 'demo',
    route: 'listThings',
    path: '/plugins/demo/things',
    ttl_seconds: 60,
    invalidated_by: ['demo.changed'],
  });
  const scope = { tenant: 't1', store: 's1' };
  await services.outbox.append(null, { name: 'demo.changed', payload: {}, source: 'demo', scope });
  await services.relay.tick();
  assert.equal((await purgeRows(store)).length, 0, 'a failed delivery announces nothing');

  fail = false;
  await services.outbox.append(null, { name: 'demo.other', payload: {}, source: 'demo', scope });
  await services.outbox.append(null, { name: 'demo.changed', payload: {}, source: 'demo', scope: PLATFORM_SCOPE });
  await services.relay.tick();
  assert.equal((await purgeRows(store)).length, 0, 'other events and the platform scope announce nothing');
});
