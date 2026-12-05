import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { AuditError, createAudit } from '../src/audit/audit.mjs';
import { prepareSystemStore } from '../src/store/index.mjs';

const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const setup = async (options = {}) => {
  const { store } = await prepareSystemStore({ dataDir: tmp() });
  return { store, audit: createAudit({ store, ...options }) };
};
const entry = (extra = {}) => ({
  actor: { type: 'staff', id: 'u1' },
  action: 'role.create',
  target: 'role/editor',
  ...extra,
});
const count = async (store) => (await store.get('SELECT COUNT(*) AS n FROM audit_log')).n;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('an entry written with a change commits with it and vanishes with it; only a transaction handle is accepted', async () => {
  const { store, audit } = await setup();
  await store.exec('CREATE TABLE role_change (id TEXT PRIMARY KEY)');
  await store.transaction(async (tx) => {
    await tx.run('INSERT INTO role_change (id) VALUES (?)', ['kept']);
    await audit.record(tx, entry({ details: { role: 'kept' } }));
  });
  await assert.rejects(
    store.transaction(async (tx) => {
      await tx.run('INSERT INTO role_change (id) VALUES (?)', ['lost']);
      await audit.record(tx, entry({ details: { role: 'lost' } }));
      throw new Error('abort');
    }),
    /abort/,
  );
  assert.deepEqual(await store.all('SELECT id FROM role_change'), [{ id: 'kept' }]);
  assert.deepEqual(
    (await audit.list()).map((row) => row.details.role),
    ['kept'],
  );
  for (const handle of [store, undefined, null, {}]) {
    await assert.rejects(
      audit.record(handle, entry()),
      (error) => error instanceof AuditError && error.code === 'audit_requires_transaction',
    );
  }
  assert.equal(await count(store), 1);
  await store.close();
});

test('entries are validated, details are redacted and bounded, and recordNow keeps scope, outcome and request id', async () => {
  const { store, audit } = await setup();
  for (const bad of [
    entry({ actor: { type: 'robot' } }),
    entry({ action: 'Bad Action' }),
    entry({ action: 'x' }),
    entry({ outcome: 'maybe' }),
    entry({ scope: { storeId: 's1' } }),
    entry({ target: 5 }),
    'text',
    null,
  ]) {
    await assert.rejects(audit.recordNow(bad), (error) => error.code === 'audit_invalid');
  }
  await audit.recordNow(entry({ details: { password: 'p-secret', note: 'ok', nested: { token: 't' } } }));
  const wide = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`field${index}`, 'x'.repeat(1900)]));
  await audit.recordNow(entry({ action: 'plugin.install', details: wide }));
  await audit.recordNow({
    actor: { type: 'plugin', id: 'shop-tools' },
    action: 'capability.denied',
    outcome: 'denied',
    scope: { tenantId: 't1', storeId: 's1' },
    requestId: 'req-1',
    details: { capability: 'network:fetch' },
  });
  const [redacted, truncated, denied] = await audit.list();
  assert.deepEqual(
    [redacted.details.password, redacted.details.nested.token, redacted.details.note],
    ['[redacted]', '[redacted]', 'ok'],
  );
  assert.equal(truncated.details.truncated, true);
  assert.deepEqual(
    [denied.outcome, denied.scope, denied.requestId, denied.actor],
    ['denied', { tenantId: 't1', storeId: 's1' }, 'req-1', { type: 'plugin', id: 'shop-tools' }],
  );
  assert.ok(!JSON.stringify(await store.all('SELECT details_json FROM audit_log')).includes('p-secret'));
  await store.close();
});

test('sinks get a copy after commit, never after a rollback, and cannot hurt or delay the commit', async () => {
  const failures = [];
  const { store, audit } = await setup({ onSinkError: (name, error) => failures.push([name, error.message]) });
  const seen = [];
  audit.addSink({
    name: 'collector',
    handle: (item) => seen.push(item),
  });
  audit.addSink({
    name: 'mutator',
    handle: (item) => {
      item.details.changed = true;
    },
  });
  audit.addSink({
    name: 'broken',
    handle: () => {
      throw new Error('sink down');
    },
  });
  audit.addSink({ name: 'hanging', handle: () => new Promise(() => {}) });
  assert.throws(() => audit.addSink({ name: 'collector', handle: () => {} }), AuditError);
  await store.transaction((tx) => audit.record(tx, entry({ details: { a: 1 } })));
  await assert.rejects(
    store.transaction(async (tx) => {
      await audit.record(tx, entry());
      throw new Error('abort');
    }),
    /abort/,
  );
  await wait(30);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].details, { a: 1 });
  assert.deepEqual(failures, [['broken', 'sink down']]);
  audit.removeSink('broken');
  assert.deepEqual([audit.stats().sinkFailures, audit.stats().sinks], [1, 3]);
  await store.close();
});

test('only low-value access actions are buffered; flush, size and close persist them', async () => {
  const { store, audit } = await setup({ bufferMax: 3 });
  assert.throws(
    () => audit.recordBuffered(entry({ action: 'role.create' })),
    (error) => error.code === 'audit_not_bufferable',
  );
  audit.recordBuffered(entry({ action: 'access.read' }));
  assert.deepEqual([await count(store), audit.stats().buffered], [0, 1]);
  assert.equal(await audit.flush(), 1);
  for (let i = 0; i < 3; i += 1) audit.recordBuffered(entry({ action: 'access.read' }));
  await audit.flush();
  assert.equal(await count(store), 4);
  audit.recordBuffered(entry({ action: 'access.read' }));
  await audit.close();
  assert.equal(await count(store), 5);
  assert.throws(
    () => audit.recordBuffered(entry({ action: 'access.read' })),
    (error) => error.code === 'audit_closed',
  );
  await store.close();
});

test('pruning removes old entries, records the removal and keeps everything when retention is 0', async () => {
  const { store } = await setup();
  const old = createAudit({ store, clock: () => new Date('2026-01-01T00:00:00Z') });
  await old.recordNow(entry());
  await old.recordNow(entry());
  const current = createAudit({ store, clock: () => new Date('2026-06-01T00:00:00Z'), retentionDays: 30 });
  await current.recordNow(entry({ action: 'role.delete' }));
  assert.deepEqual(await current.prune(), { removed: 2 });
  const rows = await current.list();
  assert.deepEqual(
    rows.map((row) => row.action),
    ['role.delete', 'audit.prune'],
  );
  assert.equal(rows[1].details.removed, 2);
  assert.deepEqual(await current.prune(), { removed: 0 });
  assert.deepEqual(await createAudit({ store, retentionDays: 0 }).prune(), { removed: 0 });
  assert.equal(await count(store), 2);
  await store.close();
});
