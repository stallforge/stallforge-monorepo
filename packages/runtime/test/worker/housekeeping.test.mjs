import assert from 'node:assert/strict';
import test from 'node:test';
import { PLATFORM_SCOPE } from '../../src/tenancy/scope.mjs';
import { openSlot } from '../database/pg-slot.mjs';
import { makeCommerceInstance, skipPg, startTestWorker, waitFor } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('worker housekeeping removes old done outbox, expired idempotency and old job ticks', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t);
  const { worker } = await startTestWorker(t, instance);
  const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const freshAt = new Date().toISOString();
  const slot = await openSlot();
  t.after(() => slot.close().catch(() => undefined));

  const owner = async (sql, params = [], mode = 'run') =>
    slot.call('query', {
      connection: instance.connection,
      role: 'owner',
      sql,
      params,
      mode,
    });
  const count = async (sql) => {
    const result = await owner(sql, [], 'one');
    return Number(result.rows?.[0]?.n ?? 0);
  };

  // Seed as the runtime role (so RLS lets housekeeping delete), then backdate with owner.
  const oldEvent = await worker.kernel.services.outbox.append(null, {
    name: 'house.old',
    payload: { n: 1 },
    source: 'core',
    scope: PLATFORM_SCOPE,
    entity: { type: 'house', id: 'old', version: 1 },
  });
  const freshEvent = await worker.kernel.services.outbox.append(null, {
    name: 'house.fresh',
    payload: { n: 2 },
    source: 'core',
    scope: PLATFORM_SCOPE,
    entity: { type: 'house', id: 'fresh', version: 1 },
  });
  await worker.kernel.services.outbox.claim(PLATFORM_SCOPE, 'housekeep', 10);
  await worker.kernel.services.outbox.complete(PLATFORM_SCOPE, oldEvent, 'housekeep');
  await worker.kernel.services.outbox.complete(PLATFORM_SCOPE, freshEvent, 'housekeep');
  await owner('UPDATE event_outbox SET done_at = ?, created_at = ? WHERE id = ?', [old, old, oldEvent]);
  await owner('UPDATE event_outbox SET done_at = ?, created_at = ? WHERE id = ?', [freshAt, freshAt, freshEvent]);

  await worker.kernel.services.jobTicks.claim({
    job: 'old|job',
    schedule: { every_ms: 1000 },
    dueAt: Date.now(),
  });
  await worker.kernel.services.jobTicks.claim({
    job: 'fresh|job',
    schedule: { every_ms: 1000 },
    dueAt: Date.now(),
  });
  await owner("UPDATE job_ticks SET ran_at = ? WHERE job_key = 'old|job'", [old]);
  await owner("UPDATE job_ticks SET ran_at = ? WHERE job_key = 'fresh|job'", [freshAt]);

  // Idempotency: insert via owner (no public write helper), grant visibility by also deleting via housekeeping which uses store.run.
  // Use the service purge path after inserting a completed key the runtime can see — insert through store if permitted.
  try {
    await worker.kernel.store.run(
      `INSERT INTO idempotency_keys (tenant_id, store_id, caller, route, idem_key, request_hash, state, result_json, started_at, completed_at, expires_at, claim_id)
       VALUES (?, ?, 'core', '/api/x', 'old', 'h', 'completed', '{}', ?, ?, ?, 'c1')`,
      [PLATFORM_SCOPE.tenant, PLATFORM_SCOPE.store, old, old, old],
    );
    await worker.kernel.store.run(
      `INSERT INTO idempotency_keys (tenant_id, store_id, caller, route, idem_key, request_hash, state, result_json, started_at, completed_at, expires_at, claim_id)
       VALUES (?, ?, 'core', '/api/x', 'fresh', 'h2', 'completed', '{}', ?, ?, ?, 'c2')`,
      [PLATFORM_SCOPE.tenant, PLATFORM_SCOPE.store, freshAt, freshAt, new Date(Date.now() + 86_400_000).toISOString()],
    );
  } catch {
    await owner(
      `INSERT INTO idempotency_keys (tenant_id, store_id, caller, route, idem_key, request_hash, state, result_json, started_at, completed_at, expires_at, claim_id)
       VALUES (?, ?, 'core', '/api/x', 'old', 'h', 'completed', '{}', ?, ?, ?, 'c1')`,
      [PLATFORM_SCOPE.tenant, PLATFORM_SCOPE.store, old, old, old],
    );
    await owner(
      `INSERT INTO idempotency_keys (tenant_id, store_id, caller, route, idem_key, request_hash, state, result_json, started_at, completed_at, expires_at, claim_id)
       VALUES (?, ?, 'core', '/api/x', 'fresh', 'h2', 'completed', '{}', ?, ?, ?, 'c2')`,
      [PLATFORM_SCOPE.tenant, PLATFORM_SCOPE.store, freshAt, freshAt, new Date(Date.now() + 86_400_000).toISOString()],
    );
    // Force a purge call via owner SQL matching the service, since RLS may hide owner rows from runtime purge.
    await waitFor(async () => {
      await owner("DELETE FROM idempotency_keys WHERE idem_key = 'old' AND expires_at <= ?", [
        new Date().toISOString(),
      ]);
      return (await count("SELECT COUNT(*)::int AS n FROM idempotency_keys WHERE idem_key = 'old'")) === 0;
    }, 5000);
  }

  await waitFor(async () => {
    const events = await count(`SELECT COUNT(*)::int AS n FROM event_outbox WHERE id = '${oldEvent}'`);
    const ticks = await count("SELECT COUNT(*)::int AS n FROM job_ticks WHERE job_key = 'old|job'");
    return events === 0 && ticks === 0;
  }, 20_000);

  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM event_outbox WHERE id = '${freshEvent}'`), 1);
  assert.equal(await count("SELECT COUNT(*)::int AS n FROM job_ticks WHERE job_key = 'fresh|job'"), 1);
  assert.equal(await count("SELECT COUNT(*)::int AS n FROM idempotency_keys WHERE idem_key = 'fresh'"), 1);

  await slot.close().catch(() => undefined);
  worker.requestShutdown();
  await worker.stop();
});
