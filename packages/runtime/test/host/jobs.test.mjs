// Real loader and real plugin folders. The jobs module takes a timer function and a clock so a test fires a timer without waiting.
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextCron, parseCron } from '../../src/host/cron.mjs';
import { createJobs } from '../../src/host/jobs.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';

const at = (text) => new Date(text);
const next = (expression, after) => nextCron(parseCron(expression), at(after))?.toISOString() ?? null;

test('cron: valid and invalid expressions', () => {
  for (const good of ['* * * * *', '*/15 * * * *', '0 3 * * *', '5,35 1-3 * 1,6 1-5', '0 0 29 2 *', '0 12 * * 7'])
    assert.notEqual(parseCron(good), null, good);
  for (const bad of [
    '',
    '* * * *',
    '60 * * * *',
    '* 24 * * *',
    '* * 0 * *',
    '* * * 13 *',
    '*/0 * * * *',
    'a b c d e',
    '5-3 * * * *',
    '* * * * 8',
  ])
    assert.equal(parseCron(bad), null, bad);
});

test('cron: next run times in UTC, day rules, leap day', () => {
  assert.equal(next('*/15 * * * *', '2026-03-01T10:07:30Z'), '2026-03-01T10:15:00.000Z');
  assert.equal(next('0 3 * * *', '2026-03-01T03:00:00Z'), '2026-03-02T03:00:00.000Z');
  assert.equal(next('0 3 * * *', '2026-03-01T02:59:59Z'), '2026-03-01T03:00:00.000Z');
  assert.equal(next('30 23 31 * *', '2026-02-01T00:00:00Z'), '2026-03-31T23:30:00.000Z');
  assert.equal(next('0 0 1 * 1', '2026-03-02T00:00:00Z'), '2026-03-09T00:00:00.000Z');
  assert.equal(next('0 0 29 2 *', '2026-01-01T00:00:00Z'), '2028-02-29T00:00:00.000Z');
  assert.equal(next('0 12 * * 7', '2026-03-01T00:00:00Z'), '2026-03-01T12:00:00.000Z');
  assert.equal(next('0 0 31 2 *', '2026-01-01T00:00:00Z'), null);
});

const manifest = {
  capabilities: ['jobs:register'],
  jobs: [
    { id: 'tick', handler: 'tick', every_ms: 60000 },
    { id: 'nightly', handler: 'nightly', cron: '0 3 * * *' },
  ],
};
const extra =
  'tick: async () => { globalThis.__ticks = (globalThis.__ticks ?? 0) + 1; return { ticked: true }; }, nightly: async () => ({ night: true }), slow: async () => new Promise((resolve) => setTimeout(() => resolve({ slow: true }), 120)),';

async function world(t) {
  delete globalThis.__ticks;
  let now = Date.UTC(2026, 2, 1, 2, 0, 0);
  const timers = [];
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  await parts.install('worker', {
    manifest: { ...manifest, jobs: [...manifest.jobs, { id: 'slow', handler: 'slow', every_ms: 60000 }] },
    source: pluginSource('worker', { extra }),
  });
  const loader = await parts.makeLoader();
  await loader.loadAll();
  const jobs = createJobs({
    call: loader.callHandler,
    manifestOf: loader.manifestOf,
    isActive: (n) => loader.get(n)?.state === 'active',
    log: silentLogger,
    clock: () => new Date(now),
    schedule: (fn, ms) => {
      const h = { fn, ms, cleared: false };
      timers.push(h);
      return h;
    },
    cancelTimer: (h) => {
      if (h) h.cleared = true;
    },
  });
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
    loader,
    advance: (ms) => {
      now += ms;
    },
  };
}
const code = (fn) =>
  Promise.resolve()
    .then(fn)
    .then(
      () => null,
      (error) => error.code,
    );

test('attached jobs arm timers by interval and by cron, run through the plugin and re-arm', async (t) => {
  const { jobs, live, fire } = await world(t);
  jobs.attach('worker');
  assert.deepEqual(
    live()
      .map((h) => h.ms)
      .sort((a, b) => a - b),
    [60000, 60000, 3_600_000],
  );
  const every = live().find((h) => h.ms === 60000);
  await fire(every, 60000);
  assert.equal(globalThis.__ticks, 1);
  assert.equal(live().filter((h) => h.ms === 60000).length, 2);
  const status = jobs.status().find((j) => j.id === 'tick');
  assert.equal(status.last.ok, true);
});

test('a timer that fires early waits again, and a manual run returns the handler answer', async (t) => {
  const { jobs, live, fire, timers } = await world(t);
  jobs.attach('worker');
  const first = live().find((h) => h.ms === 60000);
  await fire(first, 1000);
  assert.equal(globalThis.__ticks, undefined);
  assert.ok(timers.length > 3);
  assert.deepEqual(await jobs.runJob('worker', 'tick'), { ticked: true });
  assert.equal(await code(() => jobs.runJob('worker', 'nope')), 'not_found');
});

test('register changes the schedule, cancel stops it, and bad schedules or undeclared jobs are refused', async (t) => {
  const { jobs, live } = await world(t);
  jobs.attach('worker');
  jobs.register('worker', 'tick', { every_ms: 5000 });
  assert.ok(live().some((h) => h.ms === 5000));
  jobs.register('worker', 'tick', { cron: '*/10 * * * *' });
  assert.ok(jobs.status().find((j) => j.id === 'tick').schedule.cron);
  for (const bad of [
    { every_ms: 10 },
    { every_ms: 1.5 },
    { cron: 'nope' },
    { cron: '99 * * * *' },
    { cron: '* * * * *', every_ms: 5000 },
    null,
    'x',
  ])
    assert.equal(await code(() => jobs.register('worker', 'tick', bad)), 'bad_input', JSON.stringify(bad));
  assert.equal(await code(() => jobs.register('worker', 'ghost', { every_ms: 5000 })), 'bad_input');
  jobs.cancel('worker', 'tick');
  assert.equal(await code(() => jobs.runJob('worker', 'tick')), 'not_found');
  assert.equal(jobs.status().find((j) => j.id === 'tick').cancelled, true);
});

test('a job never overlaps itself, detach and close clear every timer', async (t) => {
  const { jobs, live } = await world(t);
  jobs.attach('worker');
  const first = jobs.runJob('worker', 'slow');
  assert.equal(await code(() => jobs.runJob('worker', 'slow')), 'conflict');
  assert.deepEqual(await first, { slow: true });
  jobs.detach('worker');
  assert.equal(live().length, 0);
  assert.deepEqual(jobs.status(), []);
  jobs.attach('worker');
  assert.ok(live().length > 0);
  jobs.close();
  assert.equal(live().length, 0);
});
