// Generation routing on the active store proxy: two real SQLite stores, no PostgreSQL.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createActiveStore } from '../../src/database/active.mjs';
import { openSystemStore } from '../../src/store/sqlite-store.mjs';

const code = (expected) => (error) => {
  assert.equal(error?.code, expected, `${error?.code}: ${error?.message}`);
  return true;
};

async function openFileStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'active-'));
  const store = await openSystemStore({ filePath: path.join(dir, 'system.db') });
  t.after(async () => {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

test('the proxy follows kind, info and generation after retarget', async (t) => {
  const first = await openFileStore(t);
  const second = await openFileStore(t);
  await first.exec('CREATE TABLE a (id TEXT PRIMARY KEY)');
  await second.exec('CREATE TABLE b (id TEXT PRIMARY KEY)');
  const { store, control } = createActiveStore(first, { generation: 1 });
  assert.equal(store.kind, 'sqlite');
  assert.equal(store.generation, 1);
  assert.equal(store.info?.engine, 'sqlite');
  const { previous, generation } = control.retarget(second, { generation: 2 });
  assert.equal(previous, first);
  assert.equal(generation, 2);
  assert.equal(store.kind, second.kind);
  assert.equal(store.generation, 2);
  assert.equal(store.info, second.info);
  assert.deepEqual(control.current(), { generation: 2, kind: second.kind });
});

test('a stale or equal generation is refused and changes nothing', async (t) => {
  const first = await openFileStore(t);
  const second = await openFileStore(t);
  const { store, control } = createActiveStore(first, { generation: 3 });
  assert.throws(() => control.retarget(second, { generation: 3 }), code('store_generation_stale'));
  assert.throws(() => control.retarget(second, { generation: 2 }), code('store_generation_stale'));
  assert.equal(store.generation, 3);
  assert.deepEqual(control.current(), { generation: 3, kind: first.kind });
});

test('a non-integer generation and a store without a member are refused', async (t) => {
  const first = await openFileStore(t);
  const second = await openFileStore(t);
  const { control } = createActiveStore(first, { generation: 1 });
  assert.throws(() => control.retarget(second, { generation: 1.5 }), code('store_generation_stale'));
  assert.throws(() => control.retarget({ ...second, exec: undefined }, { generation: 2 }), code('store_misuse'));
});

test('a transaction begun before retarget commits on the old store; new calls use the new store', async (t) => {
  const first = await openFileStore(t);
  const second = await openFileStore(t);
  await first.exec('CREATE TABLE items (id TEXT PRIMARY KEY, note TEXT NOT NULL)');
  await second.exec('CREATE TABLE items (id TEXT PRIMARY KEY, note TEXT NOT NULL)');
  const { store, control } = createActiveStore(first, { generation: 1 });
  const gate = Promise.withResolvers();
  const mid = Promise.withResolvers();
  const txPromise = store.transaction(async (tx) => {
    await tx.run('INSERT INTO items (id, note) VALUES (?, ?)', ['old', 'on-first']);
    mid.resolve();
    await gate.promise;
  });
  await mid.promise;
  control.retarget(second, { generation: 2 });
  await store.run('INSERT INTO items (id, note) VALUES (?, ?)', ['new', 'on-second']);
  gate.resolve();
  await txPromise;
  assert.deepEqual(await first.all('SELECT id FROM items ORDER BY id'), [{ id: 'old' }]);
  assert.deepEqual(await second.all('SELECT id FROM items ORDER BY id'), [{ id: 'new' }]);
  assert.deepEqual(await store.all('SELECT id FROM items ORDER BY id'), [{ id: 'new' }]);
});

test('control.inFlight counts a running transaction and returns to zero', async (t) => {
  const first = await openFileStore(t);
  await first.exec('CREATE TABLE items (id TEXT PRIMARY KEY)');
  const { store, control } = createActiveStore(first, { generation: 1 });
  assert.equal(control.inFlight(), 0);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const running = store.transaction(async () => {
    started.resolve();
    await gate.promise;
  });
  await started.promise;
  assert.equal(control.inFlight(), 1);
  gate.resolve();
  await running;
  assert.equal(control.inFlight(), 0);
});

test('close closes only the current store; modules cannot reach control from store', async (t) => {
  const first = await openFileStore(t);
  const second = await openFileStore(t);
  const { store, control } = createActiveStore(first, { generation: 1 });
  control.retarget(second, { generation: 2 });
  await store.close();
  await assert.rejects(second.get('SELECT 1 AS one'), code('store_closed'));
  assert.deepEqual(await first.get('SELECT 1 AS one'), { one: 1 });
  assert.equal(store.control, undefined);
  assert.equal('control' in store, false);
});

test('a call made just before a retarget still runs on the store that was current when it was made', async (t) => {
  const first = await openFileStore(t);
  const second = await openFileStore(t);
  await first.exec('CREATE TABLE marks (id TEXT PRIMARY KEY)');
  await second.exec('CREATE TABLE marks (id TEXT PRIMARY KEY)');
  await first.run('INSERT INTO marks (id) VALUES (?)', ['first']);
  await second.run('INSERT INTO marks (id) VALUES (?)', ['second']);
  const { store, control } = createActiveStore(first, { generation: 1 });
  const insert = store.run('INSERT INTO marks (id) VALUES (?)', ['early']);
  const inTransaction = store.transaction((tx) => tx.run('INSERT INTO marks (id) VALUES (?)', ['early-tx']));
  control.retarget(second, { generation: 2 });
  await Promise.all([insert, inTransaction]);
  assert.deepEqual(await first.all('SELECT id FROM marks ORDER BY id'), [
    { id: 'early' },
    { id: 'early-tx' },
    { id: 'first' },
  ]);
  assert.deepEqual(await second.all('SELECT id FROM marks'), [{ id: 'second' }]);
});
