import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import slots from '#contracts/slots.json' with { type: 'json' };
import { sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { loadPlugin } from '../src/loader.mjs';
import { runSlotSuite } from '../src/slot-suite.mjs';
import { createFixture } from '../src/testkit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'fixtures/slots/database');
const scope = { tenant_id: 't1', store_id: 's1' };
const stock = {
  plugin: 'p-db',
  tables: [
    {
      name: 'stock',
      columns: [
        { name: 'sku', type: 'text' },
        { name: 'available', type: 'integer' },
        { name: 'amount', type: 'money' },
        { name: 'note', type: 'text', nullable: true },
        { name: 'held', type: 'integer', nullable: true },
      ],
    },
  ],
};

async function open() {
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  const call = (handler, input = {}) => fixture.host.callHandler('ref-database', handler, input);
  return { call, fixture };
}
const code = (expected) => (error) => error.code === expected;
const execute = (call, operation, input, plugin = 'p-db', where = scope) =>
  call('execute', { scope: where, plugin, operation, input });

test('the reference database plugin exports the ten handlers of the shape in order and asks for this sdk', async () => {
  const names = slots.slots.find((slot) => slot.name === 'database').handlers;
  assert.deepEqual(names, [
    'ping',
    'test_connection',
    'query',
    'begin',
    'tx_query',
    'commit',
    'rollback',
    'execute',
    'migrate',
    'close',
  ]);
  const module = await import(pathToFileURL(path.join(dir, 'index.mjs')).href);
  assert.deepEqual(Object.keys(module.handlers).sort(), [...names].sort());
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
  assert.equal(manifest.sdk, '^0.4.0');
  assert.equal(manifest.version, '0.3.0');
  assert.ok(sdkSatisfies(manifest.sdk, '0.4.0'));
});

test('the whole database suite passes with no connection and with a connection merged under each input', async () => {
  for (const options of [
    undefined,
    {
      inputDefaults: {
        connection: { runtime_url: 'postgresql://app_runtime@db.invalid/shop', pooled: false, tls_mode: 'verify-full' },
      },
    },
  ]) {
    const report = await runSlotSuite('database', dir, options);
    assert.deepEqual(
      report.results.filter((item) => item.status !== 'pass'),
      [],
    );
  }
});

test('adjust through execute changes the row once and refuses a failed guard', async () => {
  const { call } = await open();
  await call('migrate', stock);
  const made = (await execute(call, 'insert', { table: 'stock', row: { sku: 'a', available: 3, amount: '10' } }))
    .result;
  const step = (extra) => execute(call, 'adjust', { table: 'stock', id: made.id, ...extra });
  const one = (await step({ require: [{ field: 'available', op: 'gte', value: 1 }], add: { available: -1 } })).result;
  assert.equal(one.available, 2);
  assert.equal(one.version, 2);
  assert.equal((await step({ add: { amount: '-4' }, set: { sku: 'b' } })).result.amount, '6');
  await assert.rejects(
    () => step({ require: [{ field: 'available', op: 'gt', value: 5 }], add: { available: -1 } }),
    code('precondition_failed'),
  );
  await assert.rejects(() => step({ add: { amount: '-7' } }), code('bad_input'));
  await assert.rejects(() => step({ add: { sku: 1 } }), code('bad_input'));
  await assert.rejects(() => step({ add: { held: 1 } }), code('bad_input'));
  await assert.rejects(() => step({ add: { available: 1 }, set: { available: 1 } }), code('bad_input'));
  await assert.rejects(
    () => execute(call, 'adjust', { table: 'stock', id: 'missing', add: { available: 1 } }),
    code('not_found'),
  );
  assert.equal((await execute(call, 'get', { table: 'stock', id: made.id })).result.version, 3);
  await assert.rejects(() => execute(call, 'list', { table: 'stock' }), code('bad_input'));
  await assert.rejects(
    () =>
      execute(call, 'adjust', { table: 'stock', id: made.id, add: { available: 1 } }, 'p-db', {
        tenant_id: 't9',
        store_id: 's9',
      }),
    code('not_found'),
  );
});

test('query and tx_query answer only SELECT 1 AS one and refuse every other statement with bad_input', async () => {
  const { call } = await open();
  assert.deepEqual(await call('query', { sql: 'select 1 as one', mode: 'one' }), { rows: [{ one: 1 }], row_count: 1 });
  assert.deepEqual(await call('query', { sql: '  SELECT 1 AS one ; ', mode: 'all' }), {
    rows: [{ one: 1 }],
    row_count: 1,
  });
  assert.deepEqual(await call('query', { sql: 'SELECT 1 AS one', mode: 'run' }), { rows: [], row_count: 0 });
  for (const sql of ['DROP TABLE x', 'SELECT 2 AS one', 'SELECT 1 AS one; DROP TABLE x', '']) {
    await assert.rejects(() => call('query', { sql: sql || 'x', mode: 'one' }), code('bad_input'), sql);
  }
  const { tx } = await call('begin', {});
  await assert.rejects(() => call('tx_query', { tx, sql: 'DELETE FROM x', mode: 'run' }), code('bad_input'));
  await assert.rejects(() => call('tx_query', { tx: 'nope', sql: 'SELECT 1 AS one', mode: 'one' }), code('not_found'));
  assert.deepEqual(await call('rollback', { tx }), { rolled_back: true });
  await assert.rejects(() => call('tx_query', { tx, sql: 'SELECT 1 AS one', mode: 'one' }), code('not_found'));
});

test('a transaction handle is single use: commit once, then rollback is false and commit is not_found', async () => {
  const { call } = await open();
  const first = await call('begin', { role: 'owner', isolation: 'serializable', scope });
  const second = await call('begin', {});
  assert.notEqual(first.tx, second.tx);
  assert.deepEqual(await call('commit', { tx: first.tx }), { committed: true });
  assert.deepEqual(await call('rollback', { tx: first.tx }), { rolled_back: false });
  await assert.rejects(() => call('commit', { tx: first.tx }), code('not_found'));
  assert.deepEqual(await call('rollback', { tx: 'never-existed' }), { rolled_back: false });
  assert.deepEqual(await call('close', {}), { closed: 1 });
  await assert.rejects(() => call('commit', { tx: second.tx }), code('not_found'));
  assert.deepEqual(await call('close', {}), { closed: 0 });
});

test('the connection descriptor rules: unverified needs the acknowledgement, plain-local needs a loopback host', async () => {
  const { call } = await open();
  const base = { runtime_url: 'postgresql://app_runtime@db.invalid:5432/shop', pooled: false };
  await assert.rejects(
    () => call('test_connection', { connection: { ...base, tls_mode: 'encrypted-unverified' } }),
    code('bad_input'),
  );
  await assert.rejects(
    () =>
      call('test_connection', {
        connection: { ...base, tls_mode: 'encrypted-unverified', acknowledge_unverified: false },
      }),
    code('bad_input'),
  );
  assert.equal(
    (
      await call('test_connection', {
        connection: { ...base, tls_mode: 'encrypted-unverified', acknowledge_unverified: true },
      })
    ).ok,
    true,
  );
  await assert.rejects(
    () => call('test_connection', { connection: { ...base, tls_mode: 'plain-local' } }),
    code('bad_input'),
  );
  assert.equal(
    (await call('test_connection', { connection: { ...base, tls_mode: 'plain-local', local: true } })).ok,
    true,
  );
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const loopback = { ...base, runtime_url: `postgresql://app_runtime@${host}:5432/shop`, tls_mode: 'plain-local' };
    assert.equal((await call('test_connection', { connection: loopback })).ok, true, host);
  }
  await assert.rejects(
    () => call('test_connection', { connection: { ...base, runtime_url: 'not a url', tls_mode: 'verify-full' } }),
    code('bad_input'),
  );
  await assert.rejects(() => call('ping', { connection: { ...base, tls_mode: 'plain-local' } }), code('bad_input'));
  const answer = await call('test_connection', { connection: { ...base, tls_mode: 'verify-full' } });
  assert.equal(answer.ready_for_migration, true);
  assert.ok(answer.checks.every((check) => typeof check.id === 'string' && typeof check.ok === 'boolean'));
  assert.equal(answer.facts.extensions.length, 0);
});

test('an error or an answer never carries the database address or password text', async () => {
  const { call } = await open();
  const secret = 'fake-password-zzz-0417';
  const host = 'secret-host-zzz.invalid';
  const connection = {
    runtime_url: `postgresql://app_runtime:${secret}@${host}:5432/shop`,
    owner_url: `postgresql://app_owner:${secret}@${host}:5432/shop`,
    pooled: false,
    tls_mode: 'plain-local',
  };
  const seen = [];
  for (const [handler, input] of [
    ['test_connection', { connection }],
    ['ping', { connection }],
    ['query', { connection, sql: 'DROP TABLE x', mode: 'one' }],
    ['begin', { connection: { ...connection, tls_mode: 'encrypted-unverified' } }],
    ['migrate', { connection, plugin: 'p-db', tables: 5 }],
  ]) {
    try {
      seen.push(JSON.stringify(await call(handler, input)));
    } catch (error) {
      seen.push(`${error.code} ${error.message} ${JSON.stringify(error.details ?? null)}`);
    }
  }
  assert.ok(seen.length === 5);
  for (const text of seen) {
    assert.ok(!text.includes(secret), text);
    assert.ok(!text.includes(host), text);
    assert.ok(!text.includes('postgresql://'), text);
  }
});

test('migrate counts only new tables and refuses an execute on a table that was not migrated', async () => {
  const { call } = await open();
  assert.deepEqual(await call('migrate', stock), { applied: 1 });
  assert.deepEqual(await call('migrate', stock), { applied: 0 });
  await assert.rejects(() => execute(call, 'insert', { table: 'other', row: {} }), code('bad_input'));
});
