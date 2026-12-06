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
