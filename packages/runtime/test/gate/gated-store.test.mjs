import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createGatedStore } from '../../src/gate/gated-store.mjs';
import { HttpError } from '../../src/http/errors.mjs';
import { freshTarget, openSeededCutover, skipPg } from '../cutover/helpers.mjs';

const writeIdentity = (store, id) =>
  store.run(
    `INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
     VALUES (?, ?, ?, 0, 'G', 'staff', 'active', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    [id, `${id}@example.invalid`, `${id}@example.invalid`],
  );

test('gated store refuses writes only for a cutover hold', async (t) => {
  const { raw } = await openSeededCutover(t, { audit: 2 });
  const gate = createWriteGate();
  const store = createGatedStore(raw, { gate, reason: 'cutover' });

  await writeIdentity(store, 'open-1');
  const release = gate.hold('cutover');
  await assert.rejects(
    () => writeIdentity(store, 'blocked'),
    (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.code, 'unavailable');
      assert.equal(error.headers['retry-after'], '2');
      return true;
    },
  );
  await store.get('SELECT 1 AS ok');
  await store.transaction(async (tx) => tx.get('SELECT 1 AS ok'));
  await assert.rejects(
    () => store.transaction(async (tx) => writeIdentity(tx, 'blocked-tx')),
    (error) => error instanceof HttpError && error.code === 'unavailable',
  );
  release();
  await writeIdentity(store, 'after');

  const maint = gate.hold('maintenance');
  await writeIdentity(store, 'maint-ok');
  maint();
  const swap = gate.hold('swap');
  await writeIdentity(store, 'swap-ok');
  swap();
});

test('gated store on postgres refuses cutover writes', { skip: skipPg }, async (t) => {
  const target = await freshTarget(t);
  const opened = await target.openTarget(target.connection);
  await opened.migrate({});
  t.after(() => opened.close().catch(() => {}));
  const gate = createWriteGate();
  const store = createGatedStore(opened.ownerStore, { gate });
  const release = gate.hold('cutover');
  await assert.rejects(
    () =>
      store.run(
        `INSERT INTO lock_leases (tenant_id, store_id, name, owner, token, expires_at) VALUES ('platform', 'platform', 'g1', 't', 'tok', '2027-01-01T00:00:00.000Z')`,
      ),
    (error) => error instanceof HttpError,
  );
  release();
  await store.run(
    `INSERT INTO lock_leases (tenant_id, store_id, name, owner, token, expires_at) VALUES ('platform', 'platform', 'g1', 't', 'tok', '2027-01-01T00:00:00.000Z')`,
  );
});
