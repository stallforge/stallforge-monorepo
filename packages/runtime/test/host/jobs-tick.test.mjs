import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobs } from '../../src/host/jobs.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createJobTicks } from '../../src/providers/job-ticks.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../outbox/helpers.mjs';

async function runners(t, { store, count, schedule, clock }) {
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  await parts.install('worker', {
    manifest: {
      capabilities: ['jobs:register'],
      jobs: [{ id: 'tick', handler: 'tick', ...(schedule.every_ms ? schedule : { cron: schedule.cron }) }],
    },
    source: pluginSource('worker', {
      extra: 'tick: async () => { globalThis.__job_ticks = (globalThis.__job_ticks ?? 0) + 1; return { ok: true }; },',
    }),
  });
  const loader = await parts.makeLoader();
  await loader.loadAll();
  delete globalThis.__job_ticks;
  const jobs = [];
  for (let i = 0; i < count; i += 1) {
    const timers = [];
    const ticks = createJobTicks({ store, runnerId: `r${i}`, clock });
    const api = createJobs({
      call: loader.callHandler,
      manifestOf: loader.manifestOf,
      isActive: (n) => loader.get(n)?.state === 'active',
      log: silentLogger,
      clock,
      tickLock: (input) => ticks.claim(input),
      schedule: (fn, ms) => {
        const handle = { fn, ms, cleared: false };
        timers.push(handle);
        return handle;
      },
      cancelTimer: (h) => {
        if (h) h.cleared = true;
      },
    });
    api.attach('worker');
    jobs.push({ api, timers, ticks });
  }
  t.after(() => {
    for (const job of jobs) job.api.close();
  });
  return { jobs, runs: () => globalThis.__job_ticks ?? 0 };
}

test('sqlite tickLock present keeps existing job behavior', async (t) => {
  const store = await openSqliteStore(t);
  let now = Date.UTC(2026, 0, 1, 0, 0, 0);
  const clock = () => new Date(now);
  const { jobs, runs } = await runners(t, {
    store,
    count: 1,
    schedule: { every_ms: 1000 },
    clock,
  });
  const handle = jobs[0].timers.find((h) => !h.cleared);
  assert.ok(handle);
  now += 1000;
  handle.cleared = true;
  handle.fn();
  await jobs[0].api.settled();
  assert.equal(runs(), 1);
});

test('postgres three runners run a job once per tick', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  let now = Date.UTC(2026, 0, 1, 0, 0, 0);
  const clock = () => new Date(now);
  const { jobs, runs } = await runners(t, {
    store,
    count: 3,
    schedule: { every_ms: 1000 },
    clock,
  });
  for (let tick = 0; tick < 10; tick += 1) {
    now += 1000;
    await Promise.all(
      jobs.map(async (job) => {
        const handle = job.timers.find((h) => !h.cleared);
        if (!handle) return;
        handle.cleared = true;
        handle.fn();
        await job.api.settled();
      }),
    );
  }
  assert.equal(runs(), 10);
  const losers = jobs.flatMap((job) => job.api.status().map((row) => row.last?.code)).filter(Boolean);
  assert.ok(losers.includes('tick_taken'));
  const remaining = await store.get(
    "SELECT COUNT(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()",
  );
  assert.equal(Number(remaining?.n ?? 0), 0);
  const ticks = createJobTicks({ store, runnerId: 'prune', clock });
  const old = await store.run('INSERT INTO job_ticks (job_key, tick, ran_at, runner) VALUES (?, ?, ?, ?)', [
    'old|job',
    'old',
    new Date(now - 8 * 86_400_000).toISOString(),
    'x',
  ]);
  assert.equal(old.changes, 1);
  assert.equal(await ticks.prune(), 1);
});

test('postgres cron job runs once per minute tick', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  let now = Date.UTC(2026, 0, 1, 0, 0, 30);
  const clock = () => new Date(now);
  const { jobs, runs } = await runners(t, {
    store,
    count: 2,
    schedule: { cron: '* * * * *' },
    clock,
  });
  now = Date.UTC(2026, 0, 1, 0, 1, 0);
  await Promise.all(
    jobs.map(async (job) => {
      const handle = job.timers.find((h) => !h.cleared);
      if (!handle) return;
      handle.cleared = true;
      handle.fn();
      await job.api.settled();
    }),
  );
  assert.equal(runs(), 1);
});

test('tickLock store error logs and skips without running', async (t) => {
  const warnings = [];
  let now = Date.UTC(2026, 0, 1, 0, 0, 0);
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  await parts.install('worker', {
    manifest: { capabilities: ['jobs:register'], jobs: [{ id: 'tick', handler: 'tick', every_ms: 1000 }] },
    source: pluginSource('worker', {
      extra: 'tick: async () => { globalThis.__bad_tick = true; return { ok: true }; },',
    }),
  });
  const loader = await parts.makeLoader();
  await loader.loadAll();
  delete globalThis.__bad_tick;
  const timers = [];
  const jobs = createJobs({
    call: loader.callHandler,
    manifestOf: loader.manifestOf,
    isActive: (n) => loader.get(n)?.state === 'active',
    log: { ...silentLogger, warn: (event, fields) => warnings.push({ event, fields }) },
    clock: () => new Date(now),
    tickLock: async () => {
      const error = new Error('store down');
      error.code = 'store_unavailable';
      throw error;
    },
    schedule: (fn) => {
      const handle = { fn, cleared: false };
      timers.push(handle);
      return handle;
    },
    cancelTimer: (h) => {
      if (h) h.cleared = true;
    },
  });
  t.after(() => jobs.close());
  jobs.attach('worker');
  now += 1000;
  timers[0].cleared = true;
  timers[0].fn();
  await jobs.settled();
  assert.equal(globalThis.__bad_tick, undefined);
  assert.ok(warnings.some((w) => w.event === 'job_tick_failed'));
  const listed = jobs.status()[0];
  assert.equal(listed.last.code, 'tick_taken');
});
