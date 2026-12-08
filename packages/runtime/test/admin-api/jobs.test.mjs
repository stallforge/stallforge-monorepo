import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoutes, jobListStatus, routes } from '../../src/admin-api/jobs.routes.mjs';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { createLogger } from '../../src/obs/log.mjs';
import { as, call } from '../http/helpers.mjs';

test('jobListStatus covers every status word', () => {
  assert.equal(jobListStatus({ running: true }), 'running');
  assert.equal(jobListStatus({ retrying: true }), 'retrying');
  assert.equal(jobListStatus({ last: null }), 'never_run');
  assert.equal(jobListStatus({ last: { status: 'succeeded' } }), 'succeeded');
  assert.equal(jobListStatus({ last: { status: 'failed' } }), 'failed');
  assert.equal(jobListStatus({ last: { status: 'skipped' } }), 'skipped');
  assert.equal(jobListStatus({ last: { ok: true } }), 'succeeded');
  assert.equal(jobListStatus({ last: { ok: false, code: 'gate_held' } }), 'skipped');
  assert.equal(jobListStatus({ last: { ok: false, code: 'handler_failed' } }), 'failed');
});

test('jobs routes declare job:read', () => {
  assert.deepEqual(Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy])), {
    'GET /api/jobs': { permission: 'job:read' },
    'GET /api/jobs/:plugin/:id/runs': { permission: 'job:read' },
  });
});

function makeJobsLayer(bag) {
  const actors = new Map([
    ['Bearer su', { id: 'su-1', type: 'staff', superuser: true }],
    ['Bearer reader', { id: 'staff-1', type: 'staff', grants: ['job:read'] }],
    ['Bearer other', { id: 'staff-2', type: 'staff', grants: ['setting:read'] }],
  ]);
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    authenticate: async ({ headers }) => actors.get(headers.authorization) ?? null,
    logger: createLogger({ write: () => {}, level: 'error' }),
  });
  layer.register(...createRoutes(() => bag));
  return layer;
}

const sampleJobs = () => [
  {
    plugin: 'worker',
    id: 'tick',
    schedule: { every_ms: 60_000 },
    cancelled: false,
    running: false,
    due_at: '2026-03-01T10:01:00.000Z',
    last: { at: '2026-03-01T10:00:00.000Z', ok: true, code: null, attempt: 1 },
    attempt: 1,
    retrying: false,
    next_retry_at: null,
  },
  {
    plugin: 'alpha',
    id: 'nightly',
    schedule: { cron: '0 3 * * *' },
    cancelled: false,
    running: false,
    due_at: '2026-03-02T03:00:00.000Z',
    last: null,
    attempt: null,
    retrying: false,
    next_retry_at: null,
  },
];

test('GET /api/jobs lists declared jobs sorted and maps statuses', async () => {
  const lasts = new Map([
    [
      'worker|tick',
      {
        started_at: '2026-03-01T10:00:00.000Z',
        finished_at: '2026-03-01T10:00:01.000Z',
        status: 'succeeded',
        attempt: 1,
        code: null,
        message: null,
      },
    ],
  ]);
  const layer = makeJobsLayer({
    jobs: { status: sampleJobs },
    jobRuns: {
      last: async (plugin, id) => lasts.get(`${plugin}|${id}`) ?? null,
      history: async () => ({ runs: [], next_before: null }),
    },
  });
  const response = await call(layer, 'GET', '/api/jobs', { headers: as('reader') });
  assert.equal(response.status, 200);
  assert.deepEqual(
    response.json.jobs.map((j) => `${j.plugin}/${j.id}`),
    ['alpha/nightly', 'worker/tick'],
  );
  assert.equal(response.json.jobs[0].status, 'never_run');
  assert.equal(response.json.jobs[1].status, 'succeeded');
  assert.equal(response.json.jobs[1].last.duration_ms, 1000);
});

test('running and retrying override the stored last status', async () => {
  const layer = makeJobsLayer({
    jobs: {
      status: () => [
        {
          plugin: 'worker',
          id: 'a',
          schedule: { every_ms: 1000 },
          running: true,
          retrying: false,
          due_at: null,
          last: { status: 'failed' },
        },
        {
          plugin: 'worker',
          id: 'b',
          schedule: { every_ms: 1000 },
          running: false,
          retrying: true,
          due_at: null,
          last: { status: 'failed' },
        },
      ],
    },
    jobRuns: { last: async () => ({ status: 'failed', started_at: 't', finished_at: 't', attempt: 2 }) },
  });
  const body = (await call(layer, 'GET', '/api/jobs', { headers: as('reader') })).json;
  assert.equal(body.jobs.find((j) => j.id === 'a').status, 'running');
  assert.equal(body.jobs.find((j) => j.id === 'b').status, 'retrying');
});

test('skipped and failed statuses surface from stored rows', async () => {
  const layer = makeJobsLayer({
    jobs: {
      status: () => [
        { plugin: 'w', id: 's', schedule: { every_ms: 1 }, running: false, retrying: false, due_at: null, last: null },
        { plugin: 'w', id: 'f', schedule: { every_ms: 1 }, running: false, retrying: false, due_at: null, last: null },
      ],
    },
    jobRuns: {
      last: async (_p, id) =>
        id === 's'
          ? { status: 'skipped', code: 'gate_held', started_at: 't', finished_at: 't', attempt: 1, message: null }
          : {
              status: 'failed',
              code: 'handler_failed',
              started_at: 't',
              finished_at: 't',
              attempt: 1,
              message: '[redacted]',
            },
    },
  });
  const body = (await call(layer, 'GET', '/api/jobs', { headers: as('su') })).json;
  assert.equal(body.jobs.find((j) => j.id === 's').status, 'skipped');
  assert.equal(body.jobs.find((j) => j.id === 'f').status, 'failed');
  assert.equal(body.jobs.find((j) => j.id === 'f').last.message, '[redacted]');
});

test('anonymous callers get 401', async () => {
  const layer = makeJobsLayer({
    jobs: { status: () => [] },
    jobRuns: { last: async () => null, history: async () => ({ runs: [], next_before: null }) },
  });
  assert.equal((await call(layer, 'GET', '/api/jobs')).status, 401);
  assert.equal((await call(layer, 'GET', '/api/jobs/worker/tick/runs')).status, 401);
});

test('actors without job:read get 403', async () => {
  const layer = makeJobsLayer({
    jobs: { status: () => [] },
    jobRuns: { last: async () => null, history: async () => ({ runs: [], next_before: null }) },
  });
  assert.equal((await call(layer, 'GET', '/api/jobs', { headers: as('other') })).status, 403);
  assert.equal((await call(layer, 'GET', '/api/jobs/worker/tick/runs', { headers: as('other') })).status, 403);
});

test('run history is newest first with cursor; limit over 100 is refused; unknown jobs 404', async () => {
  const layer = makeJobsLayer({
    jobs: { status: sampleJobs },
    jobRuns: {
      last: async () => null,
      history: async (_plugin, _id, { limit, before }) => {
        const all = [
          {
            id: 'r3',
            started_at: '2026-03-01T10:03:00.000Z',
            finished_at: '2026-03-01T10:03:01.000Z',
            status: 'succeeded',
            attempt: 1,
            code: null,
            message: null,
          },
          {
            id: 'r2',
            started_at: '2026-03-01T10:02:00.000Z',
            finished_at: '2026-03-01T10:02:01.000Z',
            status: 'failed',
            attempt: 1,
            code: 'x',
            message: null,
          },
          {
            id: 'r1',
            started_at: '2026-03-01T10:01:00.000Z',
            finished_at: '2026-03-01T10:01:01.000Z',
            status: 'succeeded',
            attempt: 1,
            code: null,
            message: null,
          },
        ];
        const start = before ? all.findIndex((r) => r.id === before) + 1 : 0;
        const slice = all.slice(start, start + limit);
        return { runs: slice, next_before: start + limit < all.length ? slice[slice.length - 1].id : null };
      },
    },
  });
  const page = await call(layer, 'GET', '/api/jobs/worker/tick/runs?limit=2', { headers: as('reader') });
  assert.equal(page.status, 200);
  assert.deepEqual(
    page.json.runs.map((r) => r.id),
    ['r3', 'r2'],
  );
  assert.equal(page.json.next_before, 'r2');

  const next = await call(layer, 'GET', '/api/jobs/worker/tick/runs?limit=2&before=r2', { headers: as('reader') });
  assert.deepEqual(
    next.json.runs.map((r) => r.id),
    ['r1'],
  );
  assert.equal(next.json.next_before, null);

  assert.equal(
    (await call(layer, 'GET', '/api/jobs/worker/tick/runs?limit=101', { headers: as('reader') })).status,
    400,
  );
  assert.equal((await call(layer, 'GET', '/api/jobs/missing/tick/runs', { headers: as('reader') })).status, 404);
});
