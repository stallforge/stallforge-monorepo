import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bootApi,
  makeCommerceInstance,
  ownerCount,
  pluginSource,
  signInAdmin,
  skipPg,
  startTestWorker,
  waitFor,
} from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

const tickPlugin = {
  name: 'tick-worker',
  enabled: false,
  trust: 'official',
  manifest: {
    type: 'example',
    capabilities: ['jobs:register', 'events:emit'],
    events: { emits: ['tick.ran'] },
    jobs: [{ id: 'tick', handler: 'tick', every_ms: 1000 }],
  },
  source: pluginSource('tick-worker', {
    extra:
      "tick: async (_input, ctx) => { await ctx.sdk.events.emit('tick.ran', { at: new Date().toISOString() }); return { ok: true }; },",
  }),
};

test('jobs run once per tick across api and workers; worker mode keeps jobs off the api', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t, { plugins: [tickPlugin] });

  {
    const api = await bootApi(t, { ...instance, jobs: 'inline' });
    const admin = await signInAdmin(api, instance.admin);
    assertOk(await api.call('POST', '/api/plugins/tick-worker/activate', { token: admin.token }));
    await api.stop();
  }

  const apiInline = await bootApi(t, { ...instance, jobs: 'inline' });
  const w1 = await startTestWorker(t, instance, { jobs: 'worker' });
  const w2 = await startTestWorker(t, instance, { jobs: 'worker' });

  const store = w1.worker.kernel.store;
  await waitFor(
    async () => {
      const row = await store.get(
        "SELECT COUNT(DISTINCT tick) AS n FROM job_ticks WHERE job_key = 'tick-worker|tick'",
        [],
      );
      return Number(row?.n ?? 0) >= 5 ? row : false;
    },
    { timeout: 20_000, description: 'at least five distinct job ticks' },
  );
  const ticks = await store.all(
    "SELECT tick, COUNT(*) AS n FROM job_ticks WHERE job_key = 'tick-worker|tick' GROUP BY tick ORDER BY tick",
    [],
  );
  assert.ok(ticks.length >= 5, `expected several ticks, got ${ticks.length}`);
  for (const row of ticks) {
    assert.equal(Number(row.n), 1, `tick ${row.tick} ran more than once`);
  }
  const eventCount = await ownerCount(instance, "SELECT COUNT(*)::int AS n FROM event_outbox WHERE name = 'tick.ran'");
  assert.ok(eventCount >= ticks.length, `plugin rows ${eventCount} should match ticks ${ticks.length}`);

  await apiInline.stop();
  w1.worker.requestShutdown();
  await w1.worker.stop();
  w2.worker.requestShutdown();
  await w2.worker.stop();

  const apiWorker = await bootApi(t, { ...instance, jobs: 'worker' });
  const onlyWorkers = await startTestWorker(t, instance, { jobs: 'worker' });
  const other = await startTestWorker(t, instance, { jobs: 'worker' });
  const before = Number(
    (
      await onlyWorkers.worker.kernel.store.get(
        "SELECT COUNT(*) AS n FROM job_ticks WHERE job_key = 'tick-worker|tick'",
        [],
      )
    ).n,
  );
  const windowStart = Date.now();
  await waitFor(
    async () => {
      const row = await onlyWorkers.worker.kernel.store.get(
        "SELECT COUNT(*) AS n FROM job_ticks WHERE job_key = 'tick-worker|tick'",
        [],
      );
      return Number(row?.n ?? 0) > before ? row : false;
    },
    { timeout: 15_000, description: 'job ticks advance with api in worker mode' },
  );
  const rows = await onlyWorkers.worker.kernel.store.all(
    "SELECT runner, ran_at FROM job_ticks WHERE job_key = 'tick-worker|tick' ORDER BY ran_at DESC LIMIT 30",
    [],
  );
  const apiId = apiWorker.kernel.services.instanceId;
  const recent = rows.filter((r) => Date.parse(r.ran_at) > windowStart - 1000);
  assert.equal(recent.filter((r) => r.runner === apiId).length, 0, 'api in worker mode must not claim job ticks');
  assert.equal(apiWorker.kernel.background.allowRun(), false);

  const mid = Date.now();
  other.worker.requestShutdown();
  await other.worker.stop();
  await waitFor(
    async () => {
      const after = await onlyWorkers.worker.kernel.store.all(
        "SELECT ran_at FROM job_ticks WHERE job_key = 'tick-worker|tick' AND ran_at > ? ORDER BY ran_at",
        [new Date(mid).toISOString()],
      );
      return after.length >= 2 ? after : false;
    },
    { timeout: 15_000, description: 'remaining worker keeps ticking' },
  );
  const afterStop = await onlyWorkers.worker.kernel.store.all(
    "SELECT ran_at FROM job_ticks WHERE job_key = 'tick-worker|tick' AND ran_at > ? ORDER BY ran_at",
    [new Date(mid).toISOString()],
  );
  assert.ok(afterStop.length >= 2, 'remaining worker keeps ticking');
  let largestGapMs = 0;
  for (let i = 1; i < afterStop.length; i += 1) {
    const gap = Date.parse(afterStop[i].ran_at) - Date.parse(afterStop[i - 1].ran_at);
    if (gap > largestGapMs) largestGapMs = gap;
  }
  assert.ok(largestGapMs <= 2500, `largest gap ${largestGapMs}ms exceeded two ticks`);
  t.diagnostic(`largest job gap after stop: ${largestGapMs}ms`);

  // Stop the remaining worker before the test ends so freshTarget's DROP DATABASE
  // does not FORCE-terminate live pools (57P01 after asserts on slow CI).
  onlyWorkers.worker.requestShutdown();
  await onlyWorkers.worker.stop();
  await apiWorker.stop();
});

function assertOk(response, status = 200) {
  if (response.status !== status) throw new Error(`expected ${status}, got ${response.status}`);
}
