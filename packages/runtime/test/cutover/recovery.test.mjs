import assert from 'node:assert/strict';
import test from 'node:test';
import { CutoverError } from '../../src/cutover/engine.mjs';
import { bootstrapMarker, dropTarget, markPending, readMarker } from '../../src/cutover/marker.mjs';
import { recoverCutover } from '../../src/cutover/recovery.mjs';
import { promoteCandidate, putCandidate, readConnection, sealConnection } from '../../src/store/boot-connection.mjs';
import { flipBootRecord, readBootRecord } from '../../src/store/boot-record.mjs';
import { freshTarget, openSeededCutover, skipPg } from './helpers.mjs';

test('recovery rolls back a migrating cutover and finishes deferred cleanup', { skip: skipPg }, async (t) => {
  const { anchor, keyring } = await openSeededCutover(t, { audit: 10 });
  const targetEnv = await freshTarget(t);
  const opened = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => opened.close().catch(() => {}));
  const migrationId = 'mig-recover-1';
  await bootstrapMarker(opened.ownerCall, { migrationId });
  await opened.migrate({ coreOnly: true });
  await anchor.transaction(async (tx) => {
    const now = await readBootRecord(tx);
    await flipBootRecord(tx, { expectedGeneration: now.generation, state: 'migrating', migrationId });
    await putCandidate(tx, {
      plugin: targetEnv.plugin,
      sealed: sealConnection({ keyring, descriptor: targetEnv.connection }),
      migrationId,
    });
  });

  const first = await recoverCutover({
    anchor,
    keyring,
    openTarget: targetEnv.openTarget,
  });
  assert.equal(first.action, 'rolled_back');
  assert.equal(first.authoritative, 'sqlite');
  const record = await readBootRecord(anchor);
  assert.equal(record.state, 'active');
  assert.equal(record.provider, 'sqlite');
  assert.equal(await readConnection(anchor, 'candidate'), null);
  assert.equal(await readMarker(opened.ownerCall, { migrationId }), null);

  const second = await recoverCutover({ anchor, keyring, openTarget: targetEnv.openTarget });
  assert.equal(second.action, 'none');

  const pendingTarget = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => pendingTarget.close().catch(() => {}));
  await bootstrapMarker(pendingTarget.ownerCall, { migrationId: 'mig-2' });
  await pendingTarget.migrate({ coreOnly: true });
  await anchor.transaction(async (tx) => {
    const now = await readBootRecord(tx);
    await flipBootRecord(tx, { expectedGeneration: now.generation, state: 'migrating', migrationId: 'mig-2' });
    await putCandidate(tx, {
      plugin: targetEnv.plugin,
      sealed: sealConnection({ keyring, descriptor: targetEnv.connection }),
      migrationId: 'mig-2',
    });
  });
  const deferred = await recoverCutover({
    anchor,
    keyring,
    openTarget: async () => {
      throw new Error('unreachable');
    },
  });
  assert.equal(deferred.action, 'cleanup_deferred');
  assert.ok(await readConnection(anchor, 'candidate'));
  assert.equal((await readBootRecord(anchor)).state, 'active');

  const finished = await recoverCutover({ anchor, keyring, openTarget: targetEnv.openTarget });
  assert.equal(finished.action, 'rolled_back');
  assert.equal(await readConnection(anchor, 'candidate'), null);

  const live = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => live.close().catch(() => {}));
  await bootstrapMarker(live.ownerCall, { migrationId: 'keep' });
  await markPending(live.ownerCall, { migrationId: 'keep', generation: 2, checksum: 'sha256:abc' });
  await live.ownerCall('query', {
    role: 'owner',
    sql: `UPDATE cutover_ledger SET state = 'active' WHERE migration_id = ?`,
    params: ['keep'],
    mode: 'run',
  });
  await assert.rejects(
    () => dropTarget(live.ownerCall, { migrationId: 'keep' }),
    (error) => error.code === 'precondition',
  );
});

test('readMarker rethrows permission errors and returns null for a missing ledger', { skip: skipPg }, async (t) => {
  const targetEnv = await freshTarget(t);
  const owner = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => owner.close().catch(() => {}));

  assert.equal(await readMarker(owner.ownerCall), null);

  const denied = async (handler, input) => {
    if (handler === 'query' && typeof input?.sql === 'string' && /FROM cutover_ledger/i.test(input.sql)) {
      const error = /** @type {Error & { code?: string }} */ (new Error('permission denied for table cutover_ledger'));
      error.code = '42501';
      throw error;
    }
    return owner.ownerCall(handler, input);
  };
  await assert.rejects(
    () => readMarker(denied),
    (error) => error?.code === '42501',
  );

  await bootstrapMarker(owner.ownerCall, { migrationId: 'm-read' });
  const present = await readMarker(owner.ownerCall, { migrationId: 'm-read' });
  assert.equal(present?.migrationId, 'm-read');
  assert.equal(present?.state, 'preparing');
});

test('marker read failure during recovery keeps the anchor and retries later', { skip: skipPg }, async (t) => {
  const { anchor, keyring } = await openSeededCutover(t, { audit: 5 });
  const targetEnv = await freshTarget(t);
  const live = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => live.close().catch(() => {}));
  const migrationId = 'mig-unread';
  await bootstrapMarker(live.ownerCall, { migrationId });

  await anchor.transaction(async (tx) => {
    const now = await readBootRecord(tx);
    await flipBootRecord(tx, { expectedGeneration: now.generation, state: 'migrating', migrationId });
    await putCandidate(tx, {
      plugin: targetEnv.plugin,
      sealed: sealConnection({ keyring, descriptor: targetEnv.connection }),
      migrationId,
    });
    const mid = await readBootRecord(tx);
    await flipBootRecord(tx, {
      expectedGeneration: mid.generation,
      state: 'active',
      provider: 'postgres',
      connectionRef: 'boot_connection:active',
      migrationId,
    });
    await promoteCandidate(tx, { migrationId });
  });
  const afterFlip = await readBootRecord(anchor);
  await markPending(live.ownerCall, {
    migrationId,
    generation: afterFlip.generation,
    checksum: 'sha256:abc',
  });
  await live.close().catch(() => {});

  const warnings = [];
  const first = await recoverCutover({
    anchor,
    keyring,
    openTarget: async (connection, plugin) => {
      const opened = await targetEnv.openTarget(connection, plugin);
      const orig = opened.ownerCall.bind(opened);
      opened.ownerCall = async (handler, input) => {
        if (handler === 'query' && typeof input?.sql === 'string' && /FROM cutover_ledger/i.test(input.sql)) {
          const error = /** @type {Error & { code?: string }} */ (new Error('permission denied'));
          error.code = '42501';
          throw error;
        }
        return orig(handler, input);
      };
      return opened;
    },
    logger: { warn: (code, details) => warnings.push({ code, details }) },
  });
  assert.equal(first.action, 'unknown');
  assert.equal(first.authoritative, 'postgres');
  assert.equal(anchor.isRetired(), false);
  assert.ok(warnings.some((entry) => entry.code === 'cutover_marker_unreadable'));

  const second = await recoverCutover({
    anchor,
    keyring,
    openTarget: targetEnv.openTarget,
  });
  assert.equal(second.action, 'rolled_forward');
  assert.equal(anchor.isRetired(), true);
});

test('sqlite recovery does not drop a foreign table left on a candidate target', { skip: skipPg }, async (t) => {
  const { anchor, keyring } = await openSeededCutover(t, { audit: 5 });
  const targetEnv = await freshTarget(t);
  const opened = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => opened.close().catch(() => {}));
  const migrationId = 'mig-foreign-keep';
  await bootstrapMarker(opened.ownerCall, { migrationId });
  await opened.migrate({ coreOnly: true });
  await opened.ownerCall('query', {
    role: 'owner',
    sql: `CREATE TABLE foreign_keep (id TEXT PRIMARY KEY)`,
    params: [],
    mode: 'run',
  });
  await opened.ownerCall('query', {
    role: 'owner',
    sql: `INSERT INTO foreign_keep (id) VALUES ('keep-2')`,
    params: [],
    mode: 'run',
  });

  await anchor.transaction(async (tx) => {
    const now = await readBootRecord(tx);
    await flipBootRecord(tx, { expectedGeneration: now.generation, state: 'migrating', migrationId });
    await putCandidate(tx, {
      plugin: targetEnv.plugin,
      sealed: sealConnection({ keyring, descriptor: targetEnv.connection }),
      migrationId,
    });
  });

  const result = await recoverCutover({
    anchor,
    keyring,
    openTarget: targetEnv.openTarget,
  });
  assert.equal(result.action, 'rolled_back');
  const kept = await opened.ownerStore.get(`SELECT id FROM foreign_keep WHERE id = 'keep-2'`);
  assert.equal(kept?.id, 'keep-2');
});

test('postgres active with unreachable target throws target_unavailable', { skip: skipPg }, async (t) => {
  const { anchor, keyring } = await openSeededCutover(t, { audit: 2 });
  await anchor.transaction(async (tx) => {
    const now = await readBootRecord(tx);
    await flipBootRecord(tx, { expectedGeneration: now.generation, state: 'migrating', migrationId: 'm' });
    await putCandidate(tx, {
      plugin: 'database-postgres',
      sealed: sealConnection({
        keyring,
        descriptor: {
          runtime_url: 'postgres://x:y@127.0.0.1:1/nope',
          owner_url: 'postgres://x:y@127.0.0.1:1/nope',
          pooled: false,
          tls_mode: 'plain-local',
          local: true,
        },
      }),
      migrationId: 'm',
    });
    const mid = await readBootRecord(tx);
    await flipBootRecord(tx, {
      expectedGeneration: mid.generation,
      state: 'active',
      provider: 'postgres',
      connectionRef: 'boot_connection:active',
      migrationId: 'm',
    });
    await promoteCandidate(tx, { migrationId: 'm' });
  });
  await assert.rejects(
    () =>
      recoverCutover({
        anchor,
        keyring,
        openTarget: async () => {
          throw new Error('down');
        },
      }),
    (error) => error instanceof CutoverError && error.code === 'target_unavailable',
  );
});
