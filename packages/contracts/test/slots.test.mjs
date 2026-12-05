import assert from 'node:assert/strict';
import test from 'node:test';
import { SLOTS } from '../src/manifest/validate.mjs';

const EXPECTED = {
  exclusive: [
    'database',
    'cache',
    'queue',
    'lock',
    'file-storage',
    'search',
    'cdn',
    'tax',
    'login-provider',
    'notification',
    'exchange-rate',
    'template-engine',
    'media-transform',
    'allocation-strategy',
  ],
  multi: ['payment', 'fulfillment', 'backup-destination'],
  'fan-out': ['audit-sink', 'telemetry-exporter', 'event-subscriber'],
};

test('the registry lists exactly the 20 required slots with the required modes', () => {
  const actual = {};
  for (const slot of SLOTS.slots) {
    if (!actual[slot.mode]) actual[slot.mode] = [];
    actual[slot.mode].push(slot.name);
  }
  for (const mode of Object.keys(EXPECTED)) {
    assert.deepEqual([...actual[mode]].sort(), [...EXPECTED[mode]].sort(), mode);
  }
  assert.equal(SLOTS.slots.length, 20);
  assert.deepEqual(Object.keys(actual).sort(), ['exclusive', 'fan-out', 'multi']);
});

test('slot names are unique kebab-case words', () => {
  const names = SLOTS.slots.map((slot) => slot.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^[a-z][a-z0-9-]{0,40}$/);
});

test('every slot is experimental until two implementations exist', () => {
  for (const slot of SLOTS.slots) {
    assert.ok(
      slot.status === 'experimental' || slot.implementations.length >= 2,
      `${slot.name} is ${slot.status} with ${slot.implementations.length} implementations`,
    );
    assert.match(slot.contract_version, /^\d+\.\d+\.\d+$/);
  }
});

test('scope is null, store or channel, and only tax and notification are scoped', () => {
  for (const slot of SLOTS.slots) assert.ok([null, 'store', 'channel'].includes(slot.scope), slot.name);
  assert.deepEqual(
    SLOTS.slots
      .filter((slot) => slot.scope !== null)
      .map((slot) => slot.name)
      .sort(),
    ['notification', 'tax'],
  );
});

test('handlers is null (shape pending) or a list of unique handler names', () => {
  for (const slot of SLOTS.slots) {
    if (slot.handlers === null) continue;
    assert.ok(Array.isArray(slot.handlers) && slot.handlers.length > 0, slot.name);
    assert.equal(new Set(slot.handlers).size, slot.handlers.length);
    for (const handler of slot.handlers) assert.match(handler, /^[A-Za-z_][A-Za-z0-9_]{0,60}$/);
  }
});

test('the payment slot shape matches the payment contract', () => {
  const payment = SLOTS.slots.find((slot) => slot.name === 'payment');
  assert.deepEqual(payment.handlers, [
    'createSession',
    'authorize',
    'completeAction',
    'capture',
    'voidPayment',
    'refund',
    'getStatus',
    'handleWebhook',
  ]);
  assert.equal(payment.interface, 'IPaymentProvider');
});

test('every slot has an interface, a built-in default text and an implementations list', () => {
  for (const slot of SLOTS.slots) {
    assert.equal(typeof slot.interface, 'string');
    assert.equal(typeof slot.built_in_default, 'string');
    assert.ok(Array.isArray(slot.implementations));
  }
});
