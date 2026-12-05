import assert from 'node:assert/strict';
import test from 'node:test';
import { StoreError } from '../../src/store/errors.mjs';
import { openSystemStore } from '../../src/store/sqlite-store.mjs';
import { boot } from '../kernel/helpers.mjs';
import { newProviderStore, skipPg } from './pg-slot.mjs';

test('the kernel store is the active proxy over the SQLite store, at generation 1', async (t) => {
  const h = await boot(t);
  const { kernel } = h;
  assert.equal(kernel.store.kind, 'sqlite');
  assert.equal(kernel.store.generation, 1);
  assert.equal(kernel.sqliteStore.kind, 'sqlite');
  assert.notEqual(kernel.store, kernel.sqliteStore);
  assert.deepEqual(kernel.storeControl.current(), { generation: 1, kind: 'sqlite' });
  assert.equal(kernel.store.control, undefined);
  const ready = await h.call('GET', '/health/ready');
  assert.equal(ready.status, 200);
});

test('a provider store reads and writes real PostgreSQL through the plugin handlers', { skip: skipPg }, async (t) => {
  const { store, call, connection } = await newProviderStore(t);
  assert.equal(store.kind, 'postgres');
  assert.equal(store.info.engine, 'postgres');
  assert.deepEqual(await store.get('SELECT 1 AS one'), { one: 1 });
  await store.exec('CREATE TABLE items (id TEXT PRIMARY KEY, note TEXT NOT NULL)');
  const order = [];
  await store.transaction(async (tx) => {
    assert.equal((await tx.run('INSERT INTO items (id, note) VALUES (?, ?)', ['a', 'first'])).changes, 1);
    assert.deepEqual(await tx.get('SELECT note FROM items WHERE id = ?', ['a']), { note: 'first' });
    tx.afterCommit(() => order.push(['hook', 'after commit']));
    order.push(['body']);
  });
  assert.deepEqual(order, [['body'], ['hook', 'after commit']]);
  assert.deepEqual(await store.all('SELECT id FROM items'), [{ id: 'a' }]);
  const boom = new Error('boom');
  await assert.rejects(
    store.transaction(async (tx) => {
      await tx.run('INSERT INTO items (id, note) VALUES (?, ?)', ['b', 'second']);
      throw boom;
    }),
    (error) => error === boom,
  );
  assert.deepEqual(await store.all('SELECT id FROM items ORDER BY id'), [{ id: 'a' }]);
  assert.equal(store.openTransactions(), 0);
  const waiting = await call('query', {
    connection,
    role: 'owner',
    sql: "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'",
    params: [],
    mode: 'one',
  });
  assert.equal(waiting.rows[0].n, 0, 'a failed transaction leaves no connection waiting inside a transaction');
});

test('retargeting the kernel store to a provider store moves reads to PostgreSQL', { skip: skipPg }, async (t) => {
  const h = await boot(t);
  const { store: provider } = await newProviderStore(t);
  await provider.exec('CREATE TABLE moved (id TEXT PRIMARY KEY)');
  await provider.run('INSERT INTO moved (id) VALUES (?)', ['row']);
  const { previous, generation } = h.kernel.storeControl.retarget(provider, { generation: 2 });
  assert.equal(generation, 2);
  assert.equal(previous, h.kernel.sqliteStore);
  assert.equal(h.kernel.store.kind, 'postgres');
  assert.equal(h.kernel.store.generation, 2);
  assert.deepEqual(await h.kernel.store.get('SELECT id FROM moved'), { id: 'row' });
  assert.throws(
    () => h.kernel.storeControl.retarget(h.kernel.sqliteStore, { generation: 2 }),
    (error) => error instanceof StoreError && error.code === 'store_generation_stale',
  );
  h.kernel.storeControl.retarget(h.kernel.sqliteStore, { generation: 3 });
  assert.equal(h.kernel.store.kind, 'sqlite');
});

test('a SQLite store opened on its own still has the interface the proxy forwards', async (t) => {
  const store = await openSystemStore({ filePath: ':memory:' });
  t.after(() => store.close());
  for (const name of ['exec', 'run', 'get', 'all', 'transaction', 'close'])
    assert.equal(typeof store[name], 'function');
});
