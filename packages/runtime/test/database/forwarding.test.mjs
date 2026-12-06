// Transaction calls must forward connection and plugin so a mismatched plugin gets not_found.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderStore } from '../../src/database/provider.mjs';
import { pgEnv } from '../support/pg-env.mjs';
import { openSlot, scratchDatabase } from './pg-slot.mjs';

test('provider store forwards connection and plugin on tx_query, commit and rollback', async () => {
  const seen = [];
  const call = async (handler, input) => {
    seen.push({ handler, input: { ...input } });
    if (handler === 'query') return { rows: [{ version: '18' }], changes: 0 };
    if (handler === 'begin') return { tx: 'tx-1' };
    if (handler === 'tx_query') return { rows: [], changes: 0 };
    if (handler === 'commit') return { committed: true };
    if (handler === 'rollback') return { rolled_back: true };
    if (handler === 'close') return {};
    throw new Error(`unexpected ${handler}`);
  };
  const connection = { owner_url: 'postgres://x', runtime_url: 'postgres://x', tls_mode: 'plain-local' };
  const store = await createProviderStore({ call, connection, role: 'owner', plugin: 'alpha' });
  await store.transaction(async (tx) => {
    await tx.run('SELECT 1');
  });
  await store.close();
  const txCalls = seen.filter((item) => ['tx_query', 'commit', 'rollback'].includes(item.handler));
  assert.ok(txCalls.length >= 2);
  for (const item of txCalls) {
    assert.equal(item.input.plugin, 'alpha');
    assert.equal(item.input.connection, connection);
  }
  const begun = seen.find((item) => item.handler === 'begin');
  assert.equal(begun.input.plugin, 'alpha');
  assert.equal(begun.input.connection, connection);
});

test('a transaction opened by one plugin is not_found for another plugin', async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  t.after(async () => {
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      await cleaner
        .call('query', {
          connection: {
            runtime_url: process.env.PG_TEST_URL,
            owner_url: process.env.PG_TEST_URL,
            pooled: false,
            tls_mode: 'plain-local',
            local: true,
          },
          role: 'owner',
          sql: `DROP DATABASE IF EXISTS "${database.name}" WITH (FORCE)`,
          params: [],
          mode: 'run',
        })
        .catch(() => undefined);
    } finally {
      await cleaner.close().catch(() => {});
    }
  });

  const connection = database.connection;
  const call = (handler, input) => slot.call(handler, { ...input, connection });
  const opener = await createProviderStore({ call, connection, role: 'owner', plugin: 'alpha' });
  t.after(() => opener.close().catch(() => {}));

  await opener.exec(`CREATE TABLE IF NOT EXISTS forwarding_probe (id TEXT PRIMARY KEY)`);

  let stolen = null;
  await opener.transaction(async (tx) => {
    await tx.run('INSERT INTO forwarding_probe (id) VALUES (?)', ['ok']);
    // Mid-transaction: another plugin must not use this handle.
    stolen = (
      await slot.call('begin', {
        connection,
        role: 'owner',
        plugin: 'alpha',
      })
    ).tx;
  });

  // Open a real tx as alpha, then probe with beta.
  const { tx } = await slot.call('begin', { connection, role: 'owner', plugin: 'alpha' });
  await assert.rejects(
    () =>
      slot.call('tx_query', {
        connection,
        role: 'owner',
        plugin: 'beta',
        tx,
        sql: 'SELECT 1',
        params: [],
        mode: 'run',
      }),
    (error) =>
      error?.code === 'not_found' ||
      error?.details?.reason === 'unknown_tx' ||
      /not_found|unknown/i.test(String(error?.message)),
  );
  await assert.rejects(
    () => slot.call('commit', { connection, role: 'owner', plugin: 'beta', tx }),
    (error) => error?.code === 'not_found' || /not_found|unknown/i.test(String(error?.message)),
  );
  await slot.call('rollback', { connection, role: 'owner', plugin: 'alpha', tx });
  void stolen;

  // Named-plugin stores queue past the five-per-plugin open-transaction cap instead of failing tx_limit.
  const burst = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      opener.transaction(async (inner) => {
        await inner.run('INSERT INTO forwarding_probe (id) VALUES (?)', [`burst-${index}`]);
        return index;
      }),
    ),
  );
  assert.equal(burst.length, 8);
});

test('closing a provider store rejects callers queued behind active transactions with store_closed', async () => {
  const gates = [];
  const call = async (handler) => {
    if (handler === 'query') return { rows: [{ version: '18' }], row_count: 1 };
    if (handler === 'begin') return { tx: `tx-${gates.length}` };
    if (handler === 'tx_query') return { rows: [], row_count: 0 };
    if (handler === 'commit') return { committed: true };
    if (handler === 'rollback') return { rolled_back: true };
    if (handler === 'close') return {};
    throw new Error(`unexpected ${handler}`);
  };
  const connection = { owner_url: 'postgres://x', runtime_url: 'postgres://x', tls_mode: 'plain-local' };
  const store = await createProviderStore({ call, connection, role: 'runtime', plugin: 'alpha' });
  const running = Array.from({ length: 4 }, () => {
    const started = Promise.withResolvers();
    const hold = Promise.withResolvers();
    gates.push({ started, hold });
    const done = store.transaction(async () => {
      started.resolve();
      await hold.promise;
    });
    return { started: started.promise, hold, done };
  });
  await Promise.all(running.map((item) => item.started));
  const queued = store.transaction(async () => 'never');
  const closing = store.close();
  for (const item of running) item.hold.resolve();
  await Promise.all(running.map((item) => item.done));
  await closing;
  await assert.rejects(queued, (error) => error?.code === 'store_closed');
});
