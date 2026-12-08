// Admin read models for scheduled jobs: live status list and stored run history.
import { guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const text = (max) => ({ type: 'string', minLength: 1, maxLength: max });

/**
 * Derive the Jobs page status word from live job state and the last stored run.
 * @param {{
 *   running?: boolean,
 *   retrying?: boolean,
 *   last?: null | { status?: string, ok?: boolean, code?: string },
 * }} input
 */
export function jobListStatus(input) {
  if (input?.running === true) return 'running';
  if (input?.retrying === true) return 'retrying';
  const last = input?.last;
  if (last === null || last === undefined) return 'never_run';
  if (typeof last.status === 'string') {
    if (last.status === 'succeeded') return 'succeeded';
    if (last.status === 'failed') return 'failed';
    if (last.status === 'skipped') return 'skipped';
    if (last.status === 'running') return 'running';
  }
  if (last.ok === true) return 'succeeded';
  if (last.code === 'gate_held' || last.code === 'tick_taken') return 'skipped';
  if (last.ok === false) return 'failed';
  return 'never_run';
}

function durationMs(startedAt, finishedAt) {
  if (typeof startedAt !== 'string' || typeof finishedAt !== 'string') return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function viewLast(row) {
  if (row === null || row === undefined) return null;
  return {
    started_at: row.started_at ?? row.at ?? null,
    finished_at: row.finished_at ?? row.at ?? null,
    duration_ms: durationMs(row.started_at ?? row.at, row.finished_at ?? row.at),
    attempt: row.attempt ?? null,
    code: row.code ?? null,
    message: row.message ?? null,
  };
}

export function createRoutes(get) {
  const read = { permission: 'job:read' };
  return [
    defineRoute({
      method: 'GET',
      path: '/api/jobs',
      stages: afterSetup,
      policy: read,
      idempotency: 'none',
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: {},
        },
      },
      handler: guarded(async () => {
        const { jobs, jobRuns } = get();
        const live = typeof jobs?.status === 'function' ? jobs.status() : [];
        const listed = [];
        for (const job of live) {
          const stored = jobRuns ? await jobRuns.last(job.plugin, job.id) : null;
          const status = jobListStatus({
            running: job.running === true,
            retrying: job.retrying === true,
            last: stored ?? job.last,
          });
          listed.push({
            plugin: job.plugin,
            id: job.id,
            schedule: job.schedule,
            status,
            last: viewLast(
              stored ?? (job.last ? { ...job.last, started_at: job.last.at, finished_at: job.last.at } : null),
            ),
            next_run_at: job.due_at ?? null,
            attempts: job.last?.attempt ?? job.attempt ?? stored?.attempt ?? 0,
            running: job.running === true,
          });
        }
        listed.sort((a, b) => a.plugin.localeCompare(b.plugin) || a.id.localeCompare(b.id));
        return { body: { jobs: listed } };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/jobs/:plugin/:id/runs',
      stages: afterSetup,
      policy: read,
      idempotency: 'none',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['plugin', 'id'],
          properties: {
            plugin: text(200),
            id: text(200),
          },
        },
        query: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'string', maxLength: 10, pattern: '^[0-9]+$' },
            before: text(200),
          },
        },
      },
      handler: guarded(async (ctx) => {
        const { jobs, jobRuns } = get();
        const plugin = ctx.params.plugin;
        const id = ctx.params.id;
        const live = typeof jobs?.status === 'function' ? jobs.status() : [];
        if (!live.some((job) => job.plugin === plugin && job.id === id)) {
          throw new HttpError('not_found', `Job ${plugin}/${id} is not declared.`);
        }
        const limitRaw = ctx.query.limit;
        const limit = limitRaw === undefined || limitRaw === '' ? 50 : Number(limitRaw);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new HttpError('bad_input', 'limit must be an integer from 1 to 100.');
        }
        const page = jobRuns
          ? await jobRuns.history(plugin, id, { limit, before: ctx.query.before ?? null })
          : { runs: [], next_before: null };
        return {
          body: {
            runs: page.runs.map((row) => ({
              id: row.id,
              started_at: row.started_at,
              finished_at: row.finished_at,
              status: row.status,
              attempt: row.attempt,
              code: row.code,
              message: row.message,
              duration_ms: durationMs(row.started_at, row.finished_at),
            })),
            next_before: page.next_before,
          },
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin jobs routes are not bound to the kernel');
});
