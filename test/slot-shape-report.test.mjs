import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeSuite } from '../scripts/slot-shape-report.mjs';

test('summarizeSuite marks pending only for a shape result that is not run', () => {
  const pending = summarizeSuite('cache', {
    ok: true,
    results: [
      { id: 'shape', status: 'not_run' },
      { id: 'call', status: 'pass' },
    ],
  });
  assert.equal(pending.pending, true);
  assert.equal(pending.ok, true);
  assert.deepEqual(pending.failed, []);

  const failing = summarizeSuite('tax', {
    ok: false,
    results: [
      { id: 'shape', status: 'pass' },
      { id: 'call', status: 'fail' },
    ],
  });
  assert.equal(failing.pending, false);
  assert.equal(failing.ok, false);
  assert.deepEqual(failing.failed, ['call']);

  const clean = summarizeSuite('payment', { ok: true, results: [{ id: 'call', status: 'pass' }] });
  assert.equal(clean.pending, false);
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.failed, []);
});
