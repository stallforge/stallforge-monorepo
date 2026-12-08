import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobRuns, redactJobMessage } from '../../src/host/job-runs.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

async function seedScope(store) {
  await store.run(`INSERT INTO tenants (id, name, status, created_at) VALUES ('t1', 'T', 'active', ?)`, [
    '2026-01-01T00:00:00.000Z',
  ]);
  await store.run(
    `INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES ('s1', 't1', 'S', 'active', ?)`,
    ['2026-01-01T00:00:00.000Z'],
  );
  return { tenant: 't1', store: 's1' };
}

test('redactJobMessage strips bearer tokens and secret pairs and cuts to 300', () => {
  const redacted = redactJobMessage('failed Bearer abc.def.ghi and secret=super-secret-value');
  assert.equal(redacted.includes('abc.def.ghi'), false);
  assert.equal(redacted.includes('super-secret-value'), false);
  assert.ok(redacted.includes('[redacted]'));
  assert.ok(redactJobMessage('x'.repeat(500)).length <= 300);
});

test('record writes succeeded and failed rows; history is newest first; prune keeps 50', async (t) => {
  const store = await openSqliteStore(t);
  const scope = await seedScope(store);
  let now = Date.parse('2026-03-01T10:00:00.000Z');
  const runs = createJobRuns({
    store,
    clock: () => new Date(now),
    scope: () => scope,
    newId: (() => {
      let n = 0;
      return () => `run-${++n}`;
    })(),
  });

  await runs.record({
    plugin: 'worker',
    job: 'tick',
    startedAt: '2026-03-01T10:00:00.000Z',
    finishedAt: '2026-03-01T10:00:01.000Z',
    status: 'succeeded',
    attempt: 1,
    code: null,
    message: null,
  });
  await runs.record({
    plugin: 'worker',
    job: 'tick',
    startedAt: '2026-03-01T10:01:00.000Z',
    finishedAt: '2026-03-01T10:01:02.000Z',
    status: 'failed',
    attempt: 1,
    code: 'handler_failed',
    message: 'Bearer abc.def.ghi blew up',
  });

  const last = await runs.last('worker', 'tick');
  assert.equal(last.status, 'failed');
  assert.equal(last.message.includes('abc.def.ghi'), false);

  const page = await runs.history('worker', 'tick', { limit: 10 });
  assert.equal(page.runs.length, 2);
  assert.equal(page.runs[0].status, 'failed');
  assert.equal(page.runs[1].status, 'succeeded');

  for (let i = 0; i < 55; i += 1) {
    now += 1000;
    await runs.record({
      plugin: 'worker',
      job: 'tick',
      startedAt: new Date(now).toISOString(),
      finishedAt: new Date(now + 10).toISOString(),
      status: 'succeeded',
      attempt: 1,
    });
  }
  const removed = await runs.prune();
  assert.ok(removed >= 5);
  const kept = await store.get(`SELECT COUNT(*) AS n FROM job_runs WHERE plugin = 'worker' AND job_id = 'tick'`, []);
  assert.equal(Number(kept.n), 50);
});

test('recorder failure is logged and does not throw', async () => {
  const warnings = [];
  const runs = createJobRuns({
    store: {
      async run() {
        throw Object.assign(new Error('closed'), { code: 'store_closed' });
      },
    },
    scope: () => ({ tenant: 't1', store: 's1' }),
    log: { warn: (code, fields) => warnings.push({ code, fields }) },
  });
  const id = await runs.record({
    plugin: 'worker',
    job: 'tick',
    startedAt: '2026-03-01T10:00:00.000Z',
    finishedAt: '2026-03-01T10:00:01.000Z',
    status: 'succeeded',
    attempt: 1,
  });
  assert.equal(id, null);
  assert.equal(warnings[0]?.code, 'job_run_not_recorded');
});
