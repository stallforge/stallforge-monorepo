// UNTESTED DRAFT
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { flipBootRecord, initBootRecord, readBootRecord } from '../src/store/boot-record.mjs';
import { prepareSystemStore } from '../src/store/index.mjs';
import { loadCoreMigrations, runMigrations } from '../src/store/migrate.mjs';
import { openSystemStore } from '../src/store/sqlite-store.mjs';

const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-record-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const ready = async () => (await prepareSystemStore({ dataDir: tmp() })).store;
const code = (expected) => (error) => error.code === expected;

test('there is no record before init, then provider sqlite, generation 1, state active', async () => {
  const store = await openSystemStore({ dataDir: tmp() });
  await runMigrations(store, { sources: [loadCoreMigrations()] });
  assert.equal(await readBootRecord(store), null);
  const created = await store.transaction((tx) =>
    initBootRecord(tx, { provider: 'sqlite', connectionRef: 'file:system.db' }),
  );
  assert.deepEqual(
    { ...created, updatedAt: undefined },
    {
      provider: 'sqlite',
      connectionRef: 'file:system.db',
      generation: 1,
      state: 'active',
      migrationId: null,
      sourceChecksum: null,
      targetChecksum: null,
      updatedAt: undefined,
    },
  );
  assert.match(created.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  await store.close();
});

test('init never resets an existing record', async () => {
  const store = await ready();
  const again = await store.transaction((tx) => initBootRecord(tx, { provider: 'other', connectionRef: 'x' }));
  assert.equal(again.provider, 'sqlite');
  assert.equal(again.generation, 1);
  await store.close();
});

test('a switch walks active, migrating, active with a new provider, and each flip adds exactly 1 to the generation', async () => {
  const store = await ready();
  const migrating = await store.transaction((tx) =>
    flipBootRecord(tx, {
      expectedGeneration: 1,
      state: 'migrating',
      migrationId: 'm1',
      sourceChecksum: 'aaa',
      targetChecksum: 'bbb',
    }),
  );
  assert.deepEqual(
    [migrating.generation, migrating.state, migrating.migrationId, migrating.sourceChecksum],
    [2, 'migrating', 'm1', 'aaa'],
  );
  const active = await store.transaction((tx) =>
    flipBootRecord(tx, { expectedGeneration: 2, state: 'active', provider: 'postgres', connectionRef: 'env:database' }),
  );
  assert.deepEqual(
    [active.generation, active.state, active.provider, active.connectionRef],
    [3, 'active', 'postgres', 'env:database'],
  );
  await store.close();
});

test('a stale generation is a conflict and changes nothing', async () => {
  const store = await ready();
  await assert.rejects(
    store.transaction((tx) => flipBootRecord(tx, { expectedGeneration: 7, state: 'migrating' })),
    (error) => error.code === 'boot_record_conflict' && error.apiCode === 'conflict',
  );
  assert.equal((await readBootRecord(store)).generation, 1);
  await store.close();
});

test('illegal state changes and unknown states are refused, and retired is final', async () => {
  const store = await ready();
  await assert.rejects(
    store.transaction((tx) => flipBootRecord(tx, { expectedGeneration: 1, state: 'active' })),
    code('boot_record_invalid'),
  );
  await assert.rejects(
    store.transaction((tx) => flipBootRecord(tx, { expectedGeneration: 1, state: 'paused' })),
    code('boot_record_invalid'),
  );
  await store.transaction((tx) => flipBootRecord(tx, { expectedGeneration: 1, state: 'retired' }));
  await assert.rejects(
    store.transaction((tx) => flipBootRecord(tx, { expectedGeneration: 2, state: 'active' })),
    code('boot_record_invalid'),
  );
  await store.close();
});

test('a flip and another write in one transaction commit or roll back together', async () => {
  const store = await ready();
  await store.exec('CREATE TABLE marker (id TEXT PRIMARY KEY)');
  await assert.rejects(
    store.transaction(async (tx) => {
      await flipBootRecord(tx, { expectedGeneration: 1, state: 'migrating' });
      await tx.run('INSERT INTO marker (id) VALUES (?)', ['m']);
      throw new Error('abort');
    }),
    /abort/,
  );
  assert.equal((await readBootRecord(store)).generation, 1);
  assert.equal((await store.all('SELECT id FROM marker')).length, 0);
  await store.transaction(async (tx) => {
    await flipBootRecord(tx, { expectedGeneration: 1, state: 'migrating' });
    await tx.run('INSERT INTO marker (id) VALUES (?)', ['m']);
  });
  assert.equal((await readBootRecord(store)).generation, 2);
  assert.equal((await store.all('SELECT id FROM marker')).length, 1);
  await store.close();
});

test('the generation only grows over 50 flips', async () => {
  const store = await ready();
  const seen = [1];
  let state = 'active';
  for (let i = 0; i < 50; i += 1) {
    state = state === 'active' ? 'migrating' : 'active';
    const record = await store.transaction((tx) => flipBootRecord(tx, { expectedGeneration: seen.at(-1), state }));
    seen.push(record.generation);
  }
  for (let index = 0; index < seen.length - 1; index += 1) {
    assert.equal(seen[index + 1], seen[index] + 1);
  }
  await store.close();
});

test('the table itself refuses a second row and a generation below 1', async () => {
  const store = await ready();
  await assert.rejects(
    store.run(
      "INSERT INTO boot_record (id, provider, connection_ref, generation, state, updated_at) VALUES (2, 'x', 'y', 1, 'active', 'now')",
    ),
    code('store_constraint'),
  );
  await assert.rejects(store.run('UPDATE boot_record SET generation = 0 WHERE id = 1'), code('store_constraint'));
  await store.close();
});
