import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import test from 'node:test';
import { createCutover } from '../../src/cutover/engine.mjs';
import { freshTarget, openSeededCutover, skipPg } from './helpers.mjs';

test('dry-run event loop lag stays within budget', { skip: skipPg }, async (t) => {
  const audit = process.env.CUTOVER_LONG === '1' ? 1_000_000 : 50_000;
  const { anchor, keyring, gate } = await openSeededCutover(t, { audit });
  const targetEnv = await freshTarget(t);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
    chunkRows: 500,
  });

  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  const health = [];
  const timer = setInterval(() => health.push(Date.now()), 50);
  timer.unref?.();

  const result = await cutover.run({
    connection: targetEnv.connection,
    plugin: targetEnv.plugin,
    dryRun: true,
  });
  clearInterval(timer);
  histogram.disable();

  assert.equal(result.ok, true);
  const p99Ms = histogram.percentile(99) / 1e6;
  assert.ok(p99Ms <= 250, `event loop p99 ${p99Ms}ms exceeds 250ms`);

  const gaps = [];
  for (let i = 1; i < health.length; i += 1) gaps.push(health[i] - health[i - 1]);
  gaps.sort((a, b) => a - b);
  const healthP99 = gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.99))] ?? 0;
  assert.ok(healthP99 <= 250, `health tick p99 ${healthP99}ms exceeds 250ms`);
});
