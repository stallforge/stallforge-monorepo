// Slot error mapping: no database required.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mapSlotError } from '../../src/database/provider.mjs';
import { StoreError } from '../../src/store/errors.mjs';

test('mapSlotError maps unique, constraint, busy and unavailable states', () => {
  assert.equal(mapSlotError({ message: 'dup', details: { sqlstate: '23505' } }).code, 'store_unique');
  for (const state of ['23502', '23514', '23503']) {
    assert.equal(mapSlotError({ message: 'c', details: { sqlstate: state } }).code, 'store_constraint');
  }
  for (const state of ['55P03', '40001', '40P01']) {
    assert.equal(mapSlotError({ message: 'busy', details: { sqlstate: state } }).code, 'store_busy');
  }
  assert.equal(mapSlotError({ code: 'unavailable', message: 'down' }).code, 'store_unavailable');
  assert.equal(mapSlotError({ message: 'other', details: { sqlstate: 'XX000' } }).code, 'store_failed');
});

test('a StoreError passes through; the message never contains parameter values', () => {
  const original = new StoreError('store_unique', 'already there');
  assert.equal(mapSlotError(original), original);
  const secret = 'super-secret-value-xyz';
  const mapped = mapSlotError({
    message: 'insert failed',
    details: { sqlstate: '23505', params: [secret] },
  });
  assert.equal(mapped.code, 'store_unique');
  assert.equal(mapped.message.includes(secret), false);
  assert.equal(String(mapped).includes(secret), false);
});
