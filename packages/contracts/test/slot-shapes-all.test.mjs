import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkShape, compileShape, listShapes } from '../src/slot-shapes/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const registry = JSON.parse(fs.readFileSync(path.join(root, 'slots.json'), 'utf8'));
// Slots whose shape is still being written. The last shape task empties this list.
const PENDING = [];

test('every slot outside the pending list has a valid shape, registry handlers in order, and a generated spec', () => {
  for (const slot of registry.slots) {
    if (PENDING.includes(slot.name)) continue;
    const shape = listShapes().find((item) => item.slot === slot.name);
    assert.ok(shape, `${slot.name} has no shape file`);
    assert.deepEqual(checkShape(shape), [], slot.name);
    assert.deepEqual(
      slot.handlers,
      shape.handlers.map((handler) => handler.name),
      slot.name,
    );
    assert.ok(fs.existsSync(path.join(root, `specs/slot-${slot.name}.md`)), `${slot.name} has no generated spec`);
  }
  const names = new Set(registry.slots.map((slot) => slot.name));
  for (const shape of listShapes()) assert.ok(names.has(shape.slot), shape.slot);
  assert.equal(listShapes().length, registry.slots.length - PENDING.length);
});

test('payment keeps its eight handlers, its version, its three events and the hand-written webhook marker', () => {
  const payment = listShapes().find((item) => item.slot === 'payment');
  assert.deepEqual(
    payment.handlers.map((handler) => handler.name),
    ['createSession', 'authorize', 'completeAction', 'capture', 'voidPayment', 'refund', 'getStatus', 'handleWebhook'],
  );
  assert.deepEqual(payment.events, ['payment.status_changed', 'payment.refunded', 'payment.dispute_opened']);
  assert.deepEqual(payment.hand_cases, ['handleWebhook']);
  const versions = { payment: '0.3.0', database: '0.3.0', tax: '0.4.0', 'file-storage': '0.3.0' };
  for (const slot of registry.slots) assert.equal(slot.contract_version, versions[slot.name] ?? '0.2.0', slot.name);
  for (const shape of listShapes()) if (shape.slot !== 'payment') assert.equal(shape.hand_cases, undefined, shape.slot);
});

test('once nothing is pending: no slot has handlers null and the strict sync check passes', {
  skip: PENDING.length > 0 && 'shapes still pending',
}, () => {
  for (const slot of registry.slots) assert.ok(Array.isArray(slot.handlers) && slot.handlers.length > 0, slot.name);
  const run = spawnSync('node', ['tools/slot-shapes-sync.mjs', '--check'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(listShapes().length, 20);
});

test('the database shape is at 0.3.0 with ten handlers in a fixed order and stays experimental', () => {
  const shape = listShapes().find((item) => item.slot === 'database');
  const slot = registry.slots.find((item) => item.name === 'database');
  const names = [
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
  ];
  assert.equal(shape.contract_version, '0.3.0');
  assert.equal(slot.contract_version, '0.3.0');
  assert.equal(slot.status, 'experimental');
  assert.deepEqual(
    shape.handlers.map((handler) => handler.name),
    names,
  );
  assert.deepEqual(slot.handlers, names);
});

test('the database cases cover adjust, one-row queries, both ends of a transaction and the unverified connection rule', () => {
  const shape = listShapes().find((item) => item.slot === 'database');
  const ids = shape.cases.map((item) => item.id);
  for (const id of [
    'ping',
    'insert-and-get',
    'an-unknown-row-is-not-found',
    'adjust-respects-its-guards',
    'query-reads-one-row',
    'a-transaction-can-be-rolled-back',
    'a-transaction-can-be-committed',
    'an-unverified-connection-needs-the-acknowledgement',
    'test-connection-passes-for-a-working-database',
  ])
    assert.ok(ids.includes(id), id);
  const execute = shape.handlers.find((handler) => handler.name === 'execute');
  assert.equal(execute.input.operation, 'enum:get,list,insert,insert_if_absent,update,delete,batch,adjust');
});

test('database inputs refuse unknown keys, a bad tls mode, a bad query mode and a bad isolation level', () => {
  const shape = listShapes().find((item) => item.slot === 'database');
  const compiled = compileShape(shape);
  const connection = {
    runtime_url: 'postgresql://app_runtime@db.invalid/shop',
    pooled: false,
    tls_mode: 'verify-full',
  };
  assert.deepEqual(compiled.handler('test_connection').inputProblems({ connection }), []);
  assert.notDeepEqual(
    compiled.handler('test_connection').inputProblems({ connection: { ...connection, extra: 1 } }),
    [],
  );
  assert.notDeepEqual(
    compiled.handler('test_connection').inputProblems({ connection: { ...connection, tls_mode: 'off' } }),
    [],
  );
  assert.notDeepEqual(compiled.handler('query').inputProblems({ sql: 'SELECT 1', mode: 'many' }), []);
  assert.deepEqual(
    compiled.handler('query').inputProblems({ sql: 'SELECT 1', mode: 'one', params: [1, 'a', null] }),
    [],
  );
  assert.notDeepEqual(compiled.handler('query').inputProblems({ sql: 'SELECT 1', mode: 'one', timeout_ms: 0 }), []);
  assert.deepEqual(
    compiled.handler('begin').inputProblems({ scope: { tenant_id: 't1', store_id: null }, isolation: 'serializable' }),
    [],
  );
  assert.notDeepEqual(compiled.handler('begin').inputProblems({ isolation: 'dirty' }), []);
  assert.deepEqual(compiled.handler('close').inputProblems({}), []);
  assert.notDeepEqual(compiled.handler('close').inputProblems({ tx: 'x' }), []);
});
