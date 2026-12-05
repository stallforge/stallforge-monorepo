import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze } from '../../tools/lib/outbox-analyze.mjs';
import { skipPg } from './helpers.mjs';

test('analyze detects order violations and treats repeats as redelivery', () => {
  const bad = analyze([
    { entity: 'a', version: 1 },
    { entity: 'a', version: 3 },
  ]);
  assert.ok(bad.order_violations >= 1);
  const repeat = analyze([
    { entity: 'a', version: 1 },
    { entity: 'a', version: 1 },
  ]);
  assert.equal(repeat.redelivered, 1);
  assert.equal(repeat.delivered, 1);
  const good = analyze([
    { entity: 'a', version: 1 },
    { entity: 'a', version: 2 },
    { entity: 'b', version: 1 },
  ]);
  assert.equal(good.order_violations, 0);
  assert.equal(good.redelivered, 0);
});

test('outbox soak runs for five seconds without loss', { skip: skipPg }, async () => {
  const { runSoak } = await import('../../tools/lib/outbox-soak-run.mjs');
  const result = await runSoak({ seconds: 5, writers: 4, scopes: 2 });
  assert.equal(result.lost, 0, JSON.stringify(result));
  assert.equal(result.pending, 0, JSON.stringify(result));
  assert.equal(result.order_violations, 0, JSON.stringify(result));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(result.committed > 0);
  assert.ok(result.delivered > 0);
});
