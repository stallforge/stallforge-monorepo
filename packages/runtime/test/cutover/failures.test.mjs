import assert from 'node:assert/strict';
import test from 'node:test';
import { planTables, sourceDigest } from '../../src/cutover/copy.mjs';
import { CutoverError, createCutover } from '../../src/cutover/engine.mjs';
import { readMarker } from '../../src/cutover/marker.mjs';
import { readConnection } from '../../src/store/boot-connection.mjs';
import { readBootRecord } from '../../src/store/boot-record.mjs';
import { freshTarget, openSeededCutover, skipPg } from './helpers.mjs';

async function assertCleanRollback(anchor, gate, targetEnv, beforeDigests) {
  const record = await readBootRecord(anchor);
  assert.equal(record.provider, 'sqlite');
  assert.equal(record.state, 'active');
  assert.equal(record.migrationId, null);
  assert.equal(await readConnection(anchor, 'candidate'), null);
  assert.equal(gate.isHeld(), false);
  const plan = await planTables(anchor);
  // boot_record generation advances on migrating→active rollback; compare every other table.
  for (const table of plan.tables.filter((row) => row.name !== 'boot_record')) {
    assert.equal((await sourceDigest(anchor, table)).hex(), beforeDigests.get(table.name), table.name);
  }
  const owner = await targetEnv.openTarget(targetEnv.connection);
  try {
    assert.equal(await readMarker(owner.ownerCall), null);
  } finally {
    await owner.close().catch(() => {});
  }
}

test('forced verify and copy failures roll back cleanly', { skip: skipPg }, async (t) => {
  for (const kind of ['tamper', 'delete', 'throw_verified']) {
    await t.test(kind, async (t2) => {
      const { anchor, keyring, gate } = await openSeededCutover(t2, { audit: 20 });
      const targetEnv = await freshTarget(t2);
      const plan = await planTables(anchor);
      const beforeDigests = new Map();
      for (const table of plan.tables) beforeDigests.set(table.name, (await sourceDigest(anchor, table)).hex());

      const cutover = createCutover({
        anchor,
        gate,
        keyring,
        openTarget: async (connection, plugin) => {
          const liveTarget = await targetEnv.openTarget(connection, plugin);
          if (kind === 'tamper' || kind === 'delete') {
            const orig = liveTarget.digestOf.bind(liveTarget);
            let once = false;
            liveTarget.digestOf = async (table) => {
              if (!once && table.name === 'audit_log') {
                once = true;
                if (kind === 'tamper') {
                  await liveTarget.ownerStore.run(`UPDATE audit_log SET action = 'tampered' WHERE id = 'audit-00000'`);
                } else {
                  await liveTarget.ownerStore.run(`DELETE FROM audit_log WHERE id = 'audit-00000'`);
                }
              }
              return orig(table);
            };
          }
          return liveTarget;
        },
        onPoint: async (name) => {
          if (name === 'verified' && kind === 'throw_verified') throw new Error('injected');
        },
        chunkRows: 50,
      });

      await assert.rejects(
        () => cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin }),
        (error) =>
          error instanceof CutoverError &&
          (kind === 'throw_verified' ? error.code === 'copy_failed' : error.code === 'verify_failed'),
      );
      await assertCleanRollback(anchor, gate, targetEnv, beforeDigests);
    });
  }
});

test('drain timeout rolls back', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate } = await openSeededCutover(t, { audit: 5 });
  const targetEnv = await freshTarget(t);
  const plan = await planTables(anchor);
  const beforeDigests = new Map();
  for (const table of plan.tables) beforeDigests.set(table.name, (await sourceDigest(anchor, table)).hex());
  gate.addDrainable('never', () => new Promise(() => {}));
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
    drainMs: 50,
  });
  await assert.rejects(
    () => cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin }),
    (error) => error instanceof CutoverError && error.code === 'drain_timeout',
  );
  await assertCleanRollback(anchor, gate, targetEnv, beforeDigests);
});

test('activation failure leaves a permanent restart hold', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate } = await openSeededCutover(t, { audit: 20 });
  const targetEnv = await freshTarget(t);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
    activate: async () => {
      throw new Error('activation injected failure');
    },
    chunkRows: 50,
  });

  const result = await cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin });
  assert.equal(result.ok, true);
  assert.equal(result.restart_required, true);
  assert.equal(gate.isHeld(), true);
  assert.equal(gate.isHeld('restart_required'), true);

  assert.throws(
    () => gate.admit({ method: 'POST', path: '/demo', gateExempt: false }),
    (error) => error?.details?.reason === 'restart_required',
  );
  assert.throws(
    () => gate.admit({ method: 'POST', path: '/maintenance', gateExempt: true }),
    (error) => error?.details?.reason === 'restart_required',
  );
});

test('after-flip failures keep the postgres target and roll forward', { skip: skipPg }, async (t) => {
  for (const kind of ['throw_flipped', 'throw_after_promote']) {
    await t.test(kind, async (t2) => {
      const { anchor, keyring, gate } = await openSeededCutover(t2, { audit: 20 });
      const targetEnv = await freshTarget(t2);
      let promoteCalls = 0;
      const cutover = createCutover({
        anchor,
        gate,
        keyring,
        openTarget: async (connection, plugin) => {
          const live = await targetEnv.openTarget(connection, plugin);
          if (kind === 'throw_after_promote') {
            const orig = live.ownerCall.bind(live);
            live.ownerCall = async (handler, input) => {
              const result = await orig(handler, input);
              if (
                handler === 'query' &&
                typeof input?.sql === 'string' &&
                /UPDATE cutover_ledger SET state = 'active'/i.test(input.sql)
              ) {
                promoteCalls += 1;
                if (promoteCalls === 1) throw new Error('injected after promote');
              }
              return result;
            };
          }
          return live;
        },
        onPoint: async (name) => {
          if (name === 'flipped' && kind === 'throw_flipped') throw new Error('injected at flipped');
        },
        chunkRows: 50,
      });

      const outcome = await cutover
        .run({ connection: targetEnv.connection, plugin: targetEnv.plugin })
        .then((result) => ({ ok: true, result }))
        .catch((error) => ({ ok: false, error }));

      const record = await readBootRecord(anchor);
      assert.equal(record.provider, 'postgres');
      assert.equal(record.state, 'active');
      assert.equal(anchor.isRetired(), true);

      const owner = await targetEnv.openTarget(targetEnv.connection);
      t2.after(() => owner.close().catch(() => {}));
      const marker = await readMarker(owner.ownerCall);
      assert.equal(marker?.state, 'active');
      const tables = await owner.ownerStore.all(
        `SELECT table_name AS name FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
      );
      assert.ok(tables.length > 2, 'target still holds migrated tables');
      assert.ok(
        tables.some((row) => row.name === 'audit_log'),
        'audit_log survived the after-flip failure',
      );
      const audit = await owner.ownerStore.get(`SELECT COUNT(*)::int AS n FROM audit_log`);
      assert.ok(Number(audit.n) >= 20, 'copied rows survived');

      if (outcome.ok) {
        assert.equal(outcome.result.ok, true);
        assert.equal(outcome.result.restart_required, true);
      } else {
        assert.ok(outcome.error instanceof CutoverError);
        assert.notEqual(outcome.error.code, 'copy_failed');
        assert.ok(
          ['activation_failed', 'busy'].includes(outcome.error.code) || outcome.error.code !== 'target_not_empty',
        );
      }
    });
  }
});
