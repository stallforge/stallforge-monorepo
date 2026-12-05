import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPlugin } from '../src/loader.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

const contractsRoot = path.dirname(fileURLToPath(import.meta.resolve('#contracts/package.json')));
const tables = JSON.parse(
  fs.readFileSync(path.join(contractsRoot, 'fixtures/plugins/kitchen-sink/plugin.json'), 'utf8'),
).tables;
const row = (n, extra = {}) => ({
  order_id: `o${n}`,
  event_id: `e${n}`,
  status: 'created',
  amount: '1000',
  attempts: 0,
  settled: false,
  ...extra,
});

async function open(capabilities = ['data:own']) {
  const fixture = createFixture();
  const dir = makePluginDir({ manifest: baseManifest({ name: 'shop', capabilities, tables }) });
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  return { ...fixture, sdk: loaded.plugin.sdk };
}

test('the data area has exactly the eight brokered operations and no raw query', async () => {
  const { sdk } = await open();
  assert.deepEqual(Object.keys(sdk.data).sort(), [
    'adjust',
    'batch',
    'delete',
    'get',
    'insert',
    'insert_if_absent',
    'list',
    'update',
  ]);
  assert.equal(sdk.data.query, undefined);
  assert.equal(sdk.data.sql, undefined);
});

test('insert, get, update with expected version, list and delete work through the loopback transport', async () => {
  const { sdk } = await open();
  const created = await sdk.data.insert({ table: 'payments', row: row(1) });
  assert.equal(created.version, 1);
  assert.deepEqual(await sdk.data.get({ table: 'payments', id: created.id }), created);
  const updated = await sdk.data.update({
    table: 'payments',
    id: created.id,
    patch: { status: 'captured' },
    expected_version: 1,
  });
  assert.equal(updated.version, 2);
  await assert.rejects(
    () => sdk.data.update({ table: 'payments', id: created.id, patch: { status: 'x' }, expected_version: 1 }),
    (error) => error.code === 'version_conflict',
  );
  const page = await sdk.data.list({ table: 'payments', where: { status: 'captured' } });
  assert.equal(page.items.length, 1);
  assert.equal(page.next_cursor, null);
  assert.deepEqual(await sdk.data.delete({ table: 'payments', id: created.id }), { deleted: true });
});

test('a duplicate provider event changes state once: batch with a row_absent precondition', async () => {
  const { sdk } = await open();
  const payment = await sdk.data.insert({ table: 'payments', row: row(1, { event_id: null }) });
  const deliver = async (eventId, version) =>
    sdk.data.batch({
      preconditions: [{ kind: 'row_absent', table: 'payments', key: { event_id: eventId } }],
      operations: [
        { op: 'insert', table: 'payments', row: row(50, { event_id: eventId, status: 'event' }) },
        { op: 'update', table: 'payments', id: payment.id, patch: { attempts: 1 }, expected_version: version },
      ],
    });
  await deliver('evt-1', 1);
  await assert.rejects(
    () => deliver('evt-1', 2),
    (error) => error.code === 'precondition_failed',
  );
  assert.equal((await sdk.data.get({ table: 'payments', id: payment.id })).version, 2);
});

test('adjust applies a guarded change in one step over the loopback transport', async () => {
  const { sdk } = await open();
  const created = await sdk.data.insert({ table: 'payments', row: row(1, { attempts: 2 }) });
  const next = await sdk.data.adjust({
    table: 'payments',
    id: created.id,
    require: [{ field: 'attempts', op: 'gte', value: 1 }],
    add: { attempts: -1 },
  });
  assert.equal(next.attempts, 1);
  assert.equal(next.version, 2);
  await assert.rejects(
    () =>
      sdk.data.adjust({
        table: 'payments',
        id: created.id,
        require: [{ field: 'attempts', op: 'gte', value: 2 }],
        add: { attempts: -1 },
      }),
    (error) => error.code === 'precondition_failed' && error.details.index === 0 && error.details.field === 'attempts',
  );
  const after = await sdk.data.get({ table: 'payments', id: created.id });
  assert.equal(after.attempts, 1);
  assert.equal(after.version, 2);
});

test('adjust refuses bad input with a reason and a missing row with not_found', async () => {
  const { sdk } = await open();
  const created = await sdk.data.insert({ table: 'payments', row: row(1, { attempts: 2, amount: '10' }) });
  const reason = async (input) => {
    try {
      await sdk.data.adjust({ table: 'payments', id: created.id, ...input });
    } catch (error) {
      assert.equal(error.code, 'bad_input');
      return error.details.reason;
    }
    return 'no error';
  };
  assert.equal(await reason({ add: { nope: 1 } }), 'unknown_column');
  assert.equal(await reason({ add: { status: 1 } }), 'not_numeric');
  assert.equal(await reason({ add: { attempts: 1 }, set: { attempts: 3 } }), 'add_and_set');
  assert.equal(await reason({ add: { amount: '-11' } }), 'out_of_range');
  assert.equal((await sdk.data.get({ table: 'payments', id: created.id })).amount, '10');
  assert.equal((await sdk.data.adjust({ table: 'payments', id: created.id, add: { amount: '-5' } })).amount, '5');
  await assert.rejects(
    () => sdk.data.adjust({ table: 'payments', id: 'missing', add: { attempts: 1 } }),
    (error) => error.code === 'not_found',
  );
  const clash = await sdk.data.insert({ table: 'payments', row: row(2) });
  await assert.rejects(
    () => sdk.data.adjust({ table: 'payments', id: clash.id, set: { event_id: 'e1' } }),
    (error) => error.code === 'conflict',
  );
});

test('adjust works inside batch, and a failing second adjust undoes the first and reports its index', async () => {
  const { sdk } = await open();
  const one = await sdk.data.insert({ table: 'payments', row: row(1, { attempts: 5 }) });
  const two = await sdk.data.insert({ table: 'payments', row: row(2, { attempts: 0 }) });
  const step = (created, extra) => ({ op: 'adjust', table: 'payments', id: created.id, ...extra });
  const guard = [{ field: 'attempts', op: 'gte', value: 1 }];
  await assert.rejects(
    () =>
      sdk.data.batch({
        operations: [step(one, { add: { attempts: -1 } }), step(two, { require: guard, add: { attempts: -1 } })],
      }),
    (error) => error.code === 'precondition_failed' && error.details.batch_index === 1,
  );
  assert.equal((await sdk.data.get({ table: 'payments', id: one.id })).attempts, 5);
  const done = await sdk.data.batch({
    operations: [
      step(one, { require: guard, add: { attempts: -1 } }),
      step(one, { require: guard, add: { attempts: -1 } }),
    ],
  });
  assert.deepEqual(
    done.results.map((result) => result.attempts),
    [4, 3],
  );
});

test('two scopes see different rows and the plugin never passes a scope', async () => {
  const { sdk, host } = await open();
  host.setScope({ tenant: 'tenant-a', store: 'store-a' });
  await sdk.data.insert({ table: 'payments', row: row(1) });
  host.setScope({ tenant: 'tenant-a', store: 'store-b' });
  assert.equal((await sdk.data.list({ table: 'payments' })).items.length, 0);
  host.setScope({ tenant: 'tenant-a', store: 'store-a' });
  assert.equal((await sdk.data.list({ table: 'payments' })).items.length, 1);
  await assert.rejects(
    () => sdk.data.list({ table: 'payments', tenant_id: 'tenant-b' }),
    (error) => error.code === 'bad_input',
  );
  await assert.rejects(
    () => sdk.data.insert({ table: 'payments', row: row(2), store_id: 'x' }),
    (error) => error.code === 'bad_input',
  );
});

test('values that are not plain data never reach the data layer', async () => {
  const { sdk, host } = await open();
  for (const bad of [new Date(), undefined, () => 1, 10n, new Map()]) {
    await assert.rejects(
      () => sdk.data.insert({ table: 'payments', row: row(1, { raw: bad }) }),
      (error) => error.code === 'not_plain',
    );
  }
  assert.equal(host.store.rowCount({ tenant: 'tenant-test', store: 'store-test' }, 'shop', 'payments'), 0);
});

test('a plugin without the data capability is denied, and the denial is audited once', async () => {
  const { sdk, host } = await open(['audit:write']);
  await assert.rejects(
    () => sdk.data.get({ table: 'payments', id: 'x' }),
    (error) => error.code === 'capability_denied' && error.details.capability === 'data:own',
  );
  const denials = host.audit.filter((entryRow) => entryRow.action === 'capability_denied');
  assert.equal(denials.length, 1);
  assert.equal(denials[0].plugin, 'shop');
  assert.equal(denials[0].source, 'host');
});

test('adjust without the data capability is denied', async () => {
  const { sdk } = await open(['audit:write']);
  await assert.rejects(
    () => sdk.data.adjust({ table: 'payments', id: 'x', add: { attempts: 1 } }),
    (error) => error.code === 'capability_denied' && error.details.capability === 'data:own',
  );
});

test('the host also refuses a data call that did not come through the facade', async () => {
  const { host } = await open(['audit:write']);
  await assert.rejects(
    () => host.invoke('shop', 'data.list', [{ table: 'payments' }]),
    (error) => error.code === 'capability_denied',
  );
  // A method name is looked up as an own property only, so names that exist on every object are unknown too.
  for (const name of ['data.raw', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'data.__proto__']) {
    await assert.rejects(
      () => host.invoke('shop', name, [{}]),
      (error) => error.code === 'unknown_method',
      name,
    );
  }
  await assert.rejects(
    () => host.invoke('nobody', 'data.list', [{}]),
    (error) => error.code === 'unknown_plugin',
  );
});

test('the sdk object cannot be changed by the plugin', async () => {
  const { sdk } = await open();
  assert.throws(() => {
    sdk.extra = 1;
  }, TypeError);
  assert.throws(() => {
    sdk.data.insert = () => null;
  }, TypeError);
});
