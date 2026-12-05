import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkShape, listShapes } from '../src/slot-shapes/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const registry = JSON.parse(fs.readFileSync(path.join(root, 'slots.json'), 'utf8'));
// Slots whose shape is still being written. The last shape task empties this list.
const PENDING = [
  'fulfillment',
  'tax',
  'notification',
  'login-provider',
  'cdn',
  'exchange-rate',
  'template-engine',
  'media-transform',
  'allocation-strategy',
  'backup-destination',
];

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
  for (const slot of registry.slots)
    assert.equal(slot.contract_version, slot.name === 'payment' ? '0.1.0' : '0.2.0', slot.name);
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
