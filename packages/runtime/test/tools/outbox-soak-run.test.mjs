import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze, verdict } from '../../tools/lib/outbox-analyze.mjs';

test('repeated versions count as redelivered; skips ahead and regressions are order violations', () => {
  const stats = analyze([
    { entity: 'a', version: 1 },
    { entity: 'a', version: 2 },
    { entity: 'a', version: 2 }, // redelivery
    { entity: 'b', version: 2 }, // skip ahead
    { entity: 'c', version: 1 },
    { entity: 'c', version: 3 }, // skip
  ]);
  assert.equal(stats.redelivered, 1);
  assert.equal(stats.delivered, 5);
  assert.ok(stats.order_violations >= 2);
});

test('verdict fails only on lost, dead, order violations, or undrained pending', () => {
  const ok = verdict({
    committed: 10,
    delivered: 8,
    pending: 2,
    dead: 0,
    order_violations: 0,
    drained: true,
  });
  assert.equal(ok.lost, 0);
  assert.equal(ok.ok, true);

  const lost = verdict({
    committed: 10,
    delivered: 7,
    pending: 1,
    dead: 0,
    order_violations: 0,
    drained: true,
  });
  assert.equal(lost.lost, 2);
  assert.equal(lost.ok, false);
  assert.match(lost.reasons.join(' '), /lost/);

  const undrained = verdict({
    committed: 10,
    delivered: 8,
    pending: 2,
    dead: 0,
    order_violations: 0,
    drained: false,
  });
  assert.equal(undrained.ok, false);
  assert.match(undrained.reasons.join(' '), /pending/);
});
