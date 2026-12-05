import assert from 'node:assert/strict';
import test from 'node:test';
import { registerTestCleanup } from '../cutover/helpers.mjs';

test('registerTestCleanup runs later registrations before earlier ones', async (t) => {
  const order = [];
  registerTestCleanup(t, () => {
    order.push('drop');
  });
  registerTestCleanup(t, () => {
    order.push('worker');
  });
  t.after(() => {
    assert.deepEqual(order, ['worker', 'drop']);
  });
});
