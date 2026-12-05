import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteBuffer } from '../../src/cache/write-buffer.mjs';

const KIND = 'api-key.last-used';
const kinds = (log) => ({
  [KIND]: {
    lowValue: true,
    flush: async (items) => {
      log.push(items);
    },
  },
});

test('only kinds declared low value are accepted, and an unknown kind is refused', () => {
  assert.throws(() => createWriteBuffer({ kinds: { 'x.y': { flush: async () => {} } } }), /lowValue/);
  assert.throws(() => createWriteBuffer({ kinds: { a: { lowValue: false, flush: async () => {} } } }), TypeError);
  const buffer = createWriteBuffer({ kinds: kinds([]), intervalMs: 0 });
  assert.throws(() => buffer.add('order.total', 'k', 1), /not registered/);
});

test('writes to one key coalesce; flush runs on size, on a timer and on close; a failing flush is counted and never thrown', async () => {
  const log = [];
  const buffer = createWriteBuffer({ kinds: kinds(log), maxEntries: 3, intervalMs: 0 });
  buffer.add(KIND, 'a', 1);
  buffer.add(KIND, 'a', 2);
  buffer.add(KIND, 'b', 1);
  assert.equal(buffer.stats().pending, 2);
  buffer.add(KIND, 'c', 1);
  await buffer.flush();
  assert.deepEqual(log[0], [
    ['a', 2],
    ['b', 1],
    ['c', 1],
  ]);
  buffer.add(KIND, 'd', 1);
  await buffer.close();
  assert.deepEqual(log[1], [['d', 1]]);
  assert.equal(buffer.add(KIND, 'e', 1), false);
  assert.equal(buffer.stats().dropped, 1);

  const timed = [];
  const withTimer = createWriteBuffer({ kinds: kinds(timed), intervalMs: 20 });
  withTimer.add(KIND, 'x', 1);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(timed.length, 1);
  await withTimer.close();

  const errors = [];
  const failing = createWriteBuffer({
    kinds: {
      [KIND]: {
        lowValue: true,
        flush: async () => {
          throw new Error('disk');
        },
      },
    },
    intervalMs: 0,
    onError: (kind, error) => errors.push([kind, error.message]),
  });
  failing.add(KIND, 'k', 1);
  await failing.flush();
  assert.deepEqual([failing.stats().failed, errors], [1, [[KIND, 'disk']]]);
});
