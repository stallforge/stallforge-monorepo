import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TABLES } from '#contracts/src/data-api/conformance-cases.mjs';
import { createActiveBackend } from '../../src/data/active-backend.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { applyTables } from '../../src/loader/tables.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';

async function makeStore(dir) {
  const { store } = await prepareSystemStore({ dataDir: dir });
  await applyTables({ store, manifest: { name: 'shop', version: '1.0.0', tables: TABLES } });
  return store;
}

test('active backend retargets after redeclaring remembered plugins', async (t) => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'active-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'active-b-'));
  t.after(() => {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });
  const storeA = await makeStore(dirA);
  const storeB = await makeStore(dirB);
  t.after(async () => {
    await storeA.close();
    await storeB.close();
  });
  const first = createSqliteDataBackend({ store: storeA });
  const second = createSqliteDataBackend({ store: storeB });
  const { backend, control } = createActiveBackend(first);
  await backend.declare('shop', TABLES);
  assert.equal(backend.name, 'sqlite');
  assert.equal(control.current().name, 'sqlite');

  const scope = { tenant: 't1', store: 's1' };
  await backend.execute(scope, 'shop', 'insert', {
    table: 'payments',
    row: { order_id: 'o1', event_id: 'e1', status: 'created', amount: '1', attempts: 0, settled: false },
  });
  assert.equal(await first.rowCount(scope, 'shop', 'payments'), 1);

  const result = await control.retarget(second);
  assert.equal(result.redeclared, 1);
  assert.equal(backend.name, 'sqlite');
  assert.equal(await backend.rowCount(scope, 'shop', 'payments'), 0);
  await backend.execute(scope, 'shop', 'insert', {
    table: 'payments',
    row: { order_id: 'o2', event_id: 'e2', status: 'created', amount: '2', attempts: 0, settled: false },
  });
  assert.equal(await second.rowCount(scope, 'shop', 'payments'), 1);
  assert.equal(await first.rowCount(scope, 'shop', 'payments'), 1);
});

test('a failing declare during retarget leaves the current backend in place', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'active-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = await makeStore(dir);
  t.after(() => store.close());
  const first = createSqliteDataBackend({ store });
  const { backend, control } = createActiveBackend(first);
  await backend.declare('shop', TABLES);
  const broken = {
    name: 'broken',
    declare: async () => {
      throw new Error('declare failed');
    },
    execute: async () => {},
    rowCount: async () => 0,
    close: async () => {},
  };
  await assert.rejects(() => control.retarget(broken), /declare failed/);
  assert.equal(control.current().name, 'sqlite');
  assert.equal(backend.name, 'sqlite');
});

test('retarget refuses a value that is not a backend', async () => {
  const stub = {
    name: 'stub',
    declare: async () => {},
    execute: async () => {},
    rowCount: async () => 0,
    close: async () => {},
  };
  const { control } = createActiveBackend(stub);
  await assert.rejects(() => control.retarget({ name: 'x', declare() {}, execute() {} }), /rowCount/);
});
