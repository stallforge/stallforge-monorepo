import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobRuns } from '../../src/host/job-runs.mjs';
import { createJobs } from '../../src/host/jobs.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

function harness({
  everyMs = 60_000,
  handler = async () => ({ ok: true }),
  failTimes = 0,
  onRun = null,
  allowRun = () => true,
  tickLock = null,
} = {}) {
  let now = Date.UTC(2026, 2, 1, 0, 0, 0);
  const timers = [];
  let failsLeft = failTimes;
  const calls = [];
  const jobs = createJobs({
    call: async (_plugin, _handler) => {
      calls.push(now);
      if (failsLeft > 0) {
        failsLeft -= 1;
        throw Object.assign(new Error('Bearer abc.def.ghi boom secret=top'), { code: 'handler_failed' });
      }
      return handler();
    },
    manifestOf: () => ({ jobs: [{ id: 'tick', handler: 'tick', every_ms: everyMs }] }),
    isActive: () => true,
    log: silentLogger,
    clock: () => new Date(now),
    schedule: (fn, ms) => {
      const h = { fn, ms, cleared: false, kind: 'timer' };
      timers.push(h);
      return h;
    },
    cancelTimer: (h) => {
      if (h) h.cleared = true;
    },
    allowRun,
    tickLock,
    onRun,
  });
  jobs.attach('worker');
  const live = () => timers.filter((h) => !h.cleared);
  const fire = async (handle, advance) => {
    now += advance;
    handle.cleared = true;
    handle.fn();
    await jobs.settled();
  };
  return {
    jobs,
    live,
    fire,
    timers,
    calls,
    advance: (ms) => {
      now += ms;
    },
    now: () => now,
  };
}

test('successful tick records succeeded attempt 1 via onRun', async () => {
  const recorded = [];
  const h = harness({
    onRun: async (run) => {
      recorded.push(run);
    },
  });
  const timer = h.live()[0];
  await h.fire(timer, 60_000);
  const done = recorded.filter((r) => r.status === 'succeeded');
  assert.equal(done.length, 1);
  assert.equal(done[0].attempt, 1);
  assert.equal(done[0].plugin, 'worker');
  assert.equal(done[0].job, 'tick');
});

test('failures retry at 30000, 120000 and 480000 ms then stop', async () => {
  const recorded = [];
  const delays = [];
  const h = harness({
    failTimes: 5,
    everyMs: 3_600_000,
    onRun: async (run) => {
      if (run.status === 'failed' || run.status === 'succeeded') recorded.push(run);
    },
  });
  // Capture schedule delays for retries by wrapping fire of the first tick then reading next timers.
  const first = h.live()[0];
  await h.fire(first, 3_600_000);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].attempt, 1);
  assert.equal(recorded[0].status, 'failed');
  const retry1 = h.live().find((t) => t.ms === 30_000);
  assert.ok(retry1, 'first retry delay must be 30000');
  delays.push(retry1.ms);
  await h.fire(retry1, 30_000);
  const retry2 = h.live().find((t) => t.ms === 120_000);
  assert.ok(retry2, 'second retry delay must be 120000');
  delays.push(retry2.ms);
  await h.fire(retry2, 120_000);
  const retry3 = h.live().find((t) => t.ms === 480_000);
  assert.ok(retry3, 'third retry delay must be 480000');
  delays.push(retry3.ms);
  await h.fire(retry3, 480_000);
  assert.deepEqual(delays, [30_000, 120_000, 480_000]);
  const failed = recorded.filter((r) => r.status === 'failed');
  assert.equal(failed.length, 4);
  assert.equal(failed[3].attempt, 4);
  // No fifth retry timer at backoff; regular schedule re-arms.
  assert.equal(
    h.live().some((t) => t.ms === 30_000 || t.ms === 120_000 || t.ms === 480_000),
    false,
  );
  assert.ok(h.live().some((t) => t.ms === 3_600_000));
});

test('retry is skipped when the next regular tick is sooner', async () => {
  const h = harness({
    failTimes: 1,
    everyMs: 10_000,
  });
  const first = h.live()[0];
  await h.fire(first, 10_000);
  // Regular delay 10s is sooner than 30s retry, so only the regular timer remains.
  assert.equal(
    h.live().some((t) => t.ms === 30_000),
    false,
  );
  assert.ok(h.live().some((t) => t.ms === 10_000));
});

test('gate_held and tick_taken store skipped and do not retry', async () => {
  const recorded = [];
  const gated = harness({
    allowRun: () => false,
    everyMs: 60_000,
    onRun: async (run) => recorded.push(run),
  });
  await gated.fire(gated.live()[0], 60_000);
  assert.equal(
    recorded.some((r) => r.status === 'skipped' && r.code === 'gate_held'),
    true,
  );
  assert.equal(
    gated.live().some((t) => t.ms === 30_000),
    false,
  );

  const recorded2 = [];
  const locked = harness({
    tickLock: async () => false,
    everyMs: 60_000,
    onRun: async (run) => recorded2.push(run),
  });
  await locked.fire(locked.live()[0], 60_000);
  assert.equal(
    recorded2.some((r) => r.status === 'skipped' && r.code === 'tick_taken'),
    true,
  );
  assert.equal(
    locked.live().some((t) => t.ms === 30_000),
    false,
  );
});

test('onRun throwing does not change the job outcome', async () => {
  const h = harness({
    onRun: async () => {
      throw Object.assign(new Error('db closed'), { code: 'store_closed' });
    },
  });
  await h.fire(h.live()[0], 60_000);
  const status = h.jobs.status().find((j) => j.id === 'tick');
  assert.equal(status.last.ok, true);
});

test('detach cancels a pending retry timer', async () => {
  const h = harness({ failTimes: 1, everyMs: 3_600_000 });
  await h.fire(h.live()[0], 3_600_000);
  assert.ok(h.live().some((t) => t.ms === 30_000));
  h.jobs.detach('worker');
  assert.equal(h.live().length, 0);
});

test('manual runJob does not arm retries', async () => {
  let fails = 1;
  const h = harness({
    everyMs: 3_600_000,
    handler: async () => {
      if (fails > 0) {
        fails -= 1;
        throw Object.assign(new Error('nope'), { code: 'handler_failed' });
      }
      return { ok: true };
    },
  });
  // Clear the scheduled timer noise by cancelling after attach — call runJob directly.
  await assert.rejects(() => h.jobs.runJob('worker', 'tick'));
  assert.equal(
    h.live().some((t) => t.ms === 30_000),
    false,
  );
});

test('stored messages are redacted when recorded through jobRuns', async (t) => {
  const store = await openSqliteStore(t);
  await store.run(`INSERT INTO tenants (id, name, status, created_at) VALUES ('t1', 'T', 'active', ?)`, [
    '2026-01-01T00:00:00.000Z',
  ]);
  await store.run(
    `INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES ('s1', 't1', 'S', 'active', ?)`,
    ['2026-01-01T00:00:00.000Z'],
  );
  const jobRuns = createJobRuns({
    store,
    scope: () => ({ tenant: 't1', store: 's1' }),
  });
  const h = harness({
    failTimes: 1,
    everyMs: 3_600_000,
    onRun: (run) => jobRuns.record(run),
  });
  await h.fire(h.live()[0], 3_600_000);
  const last = await jobRuns.last('worker', 'tick');
  assert.equal(last.status, 'failed');
  assert.equal(String(last.message).includes('abc.def.ghi'), false);
  assert.equal(String(last.message).includes('top'), false);
});
