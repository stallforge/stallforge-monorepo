import assert from 'node:assert/strict';
import test from 'node:test';
import { planTables } from '../../src/cutover/copy.mjs';
import { createCutover } from '../../src/cutover/engine.mjs';
import { runScoped, TENANT_WIDE_STORE } from '../../src/tenancy/scope.mjs';
import { freshTarget, openSeededCutover, skipPg } from './helpers.mjs';

test('scoped rows copy across scopes and stay invisible across them', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate, raw } = await openSeededCutover(t, { audit: 5 });
  const at = '2026-12-03T00:00:00.000Z';
  await raw.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES ('tenant-b', 'B', 'active', NULL, ?)`,
    [at],
  );
  await raw.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES ('store-b', 'tenant-b', 'B', 'active', NULL, ?)`,
    [at],
  );
  await raw.run(
    `INSERT INTO event_outbox (id, tenant_id, store_id, entity_type, entity_id, entity_version, name, source, payload_json, status, attempts, available_at, claimed_by, claimed_until, last_error, created_at, done_at)
     VALUES ('eo-b', 'tenant-b', 'store-b', 'order', 'o2', 1, 'order.created', 'core', '{}', 'pending', 0, ?, NULL, NULL, NULL, ?, NULL)`,
    [at, at],
  );
  await raw.run(
    `INSERT INTO event_outbox (id, tenant_id, store_id, entity_type, entity_id, entity_version, name, source, payload_json, status, attempts, available_at, claimed_by, claimed_until, last_error, created_at, done_at)
     VALUES ('eo-t', 'tenant-a', ?, 'order', 'o3', 1, 'order.created', 'core', '{}', 'pending', 0, ?, NULL, NULL, NULL, ?, NULL)`,
    [TENANT_WIDE_STORE, at, at],
  );
  // Tenant-wide visibility uses store: null with the runtime role (maps to store_id '-').

  const targetEnv = await freshTarget(t);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
  });
  const result = await cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin });
  assert.equal(result.ok, true);

  const owner = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => owner.close().catch(() => {}));
  const runtime = await owner.openRuntimeStore();
  t.after(() => runtime.close().catch(() => {}));

  const inA = await runScoped(runtime, { tenant: 'tenant-a', store: 'store-a' }, (tx) =>
    tx.all('SELECT id FROM event_outbox ORDER BY id'),
  );
  const inB = await runScoped(runtime, { tenant: 'tenant-b', store: 'store-b' }, (tx) =>
    tx.all('SELECT id FROM event_outbox ORDER BY id'),
  );
  assert.deepEqual(inA.map((r) => r.id).sort(), ['eo-1', 'eo-t']);
  assert.deepEqual(
    inB.map((r) => r.id),
    ['eo-b'],
  );

  const plan = await planTables(anchor);
  assert.ok(plan.tables.some((table) => table.name === 'event_outbox' && table.scoped));
});
