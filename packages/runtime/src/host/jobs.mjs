// Scheduled work. The manifest declares jobs; the host owns the timers (interval or cron) and runs the named handler through
// the guarded call path. A job never overlaps itself, timers never keep the process alive, and a detached plugin loses its jobs.
// Failed scheduled ticks retry with capped exponential backoff; every attempt is reported through onRun.
import { clearTimeout as clearNative, setTimeout as setNative } from 'node:timers';
import { newId } from '../store/normalize.mjs';
import { nextCron, parseCron } from './cron.mjs';
import { bad, HostError } from './errors.mjs';

const MAX_WAIT = 2 ** 31 - 1;
const DEFAULT_RETRY = Object.freeze({ max: 3, baseMs: 30_000, factor: 4, capMs: 900_000 });

const defaultSchedule = (fn, ms) => {
  const handle = setNative(fn, ms);
  handle.unref();
  return handle;
};

/**
 * @param {{
 *   call: Function,
 *   manifestOf: Function,
 *   isActive: Function,
 *   log: any,
 *   clock?: () => Date,
 *   schedule?: Function,
 *   cancelTimer?: Function,
 *   allowRun?: () => boolean,
 *   tickLock?: null | ((input: { job: string, schedule: object, dueAt: number | null }) => Promise<boolean>),
 *   onRun?: null | ((run: object) => any),
 *   retry?: { max?: number, baseMs?: number, factor?: number, capMs?: number },
 * }} options
 */
export function createJobs({
  call,
  manifestOf,
  isActive,
  log,
  clock = () => new Date(),
  schedule = defaultSchedule,
  cancelTimer = clearNative,
  allowRun = () => true,
  tickLock = null,
  onRun = null,
  retry: retryOption = DEFAULT_RETRY,
}) {
  const retry = {
    max: Number.isInteger(retryOption?.max) ? retryOption.max : DEFAULT_RETRY.max,
    baseMs: Number.isFinite(retryOption?.baseMs) ? retryOption.baseMs : DEFAULT_RETRY.baseMs,
    factor: Number.isFinite(retryOption?.factor) ? retryOption.factor : DEFAULT_RETRY.factor,
    capMs: Number.isFinite(retryOption?.capMs) ? retryOption.capMs : DEFAULT_RETRY.capMs,
  };
  const jobs = new Map();
  const attached = new Set();
  const running = new Set();
  let closed = false;
  const keyOf = (plugin, id) => `${plugin}|${id}`;

  function ensure(plugin) {
    for (const declared of manifestOf(plugin)?.jobs ?? []) {
      const key = keyOf(plugin, declared.id);
      if (!jobs.has(key)) {
        jobs.set(key, {
          plugin,
          id: declared.id,
          handler: declared.handler,
          schedule: declared.cron ? { cron: declared.cron } : { every_ms: declared.every_ms },
          cancelled: false,
          busy: false,
          timer: null,
          retryTimer: null,
          dueAt: null,
          last: null,
          retry: null,
        });
      }
    }
  }
  function delayOf(job) {
    if (job.schedule.every_ms !== undefined) return job.schedule.every_ms;
    const spec = parseCron(job.schedule.cron);
    const next = spec === null ? null : nextCron(spec, clock());
    return next === null ? null : Math.max(1000, next.getTime() - clock().getTime());
  }
  function stop(job) {
    if (job.timer !== null) cancelTimer(job.timer);
    job.timer = null;
    if (job.retryTimer !== null) cancelTimer(job.retryTimer);
    job.retryTimer = null;
  }
  function clearRetry(job) {
    if (job.retryTimer !== null) cancelTimer(job.retryTimer);
    job.retryTimer = null;
    job.retry = null;
  }
  function retryDelayAfter(failedAttempt) {
    const exp = Math.max(0, failedAttempt - 1);
    return Math.min(retry.baseMs * retry.factor ** exp, retry.capMs);
  }
  async function notifyRun(payload) {
    if (typeof onRun !== 'function') return;
    try {
      await onRun(payload);
    } catch (error) {
      log.warn('job_run_not_recorded', {
        plugin: payload.plugin,
        job: payload.job,
        code: /** @type {{ code?: string }} */ (error)?.code ?? 'failed',
      });
    }
  }
  function arm(job) {
    stop(job);
    if (closed || job.cancelled || !attached.has(job.plugin)) return;
    const delay = delayOf(job);
    if (delay === null) {
      log.warn('job_schedule_unusable', { plugin: job.plugin, job: job.id });
      return;
    }
    job.dueAt = clock().getTime() + delay;
    wait(job);
  }
  function armRetry(job, nextAttempt) {
    if (closed || job.cancelled || !attached.has(job.plugin)) {
      clearRetry(job);
      return;
    }
    const delay = retryDelayAfter(nextAttempt - 1);
    const regular = delayOf(job);
    if (regular !== null && regular <= delay) {
      clearRetry(job);
      arm(job);
      return;
    }
    if (job.timer !== null) cancelTimer(job.timer);
    job.timer = null;
    if (job.retryTimer !== null) cancelTimer(job.retryTimer);
    job.retry = { attempt: nextAttempt, nextAt: clock().getTime() + delay };
    job.retryTimer = schedule(
      () => {
        job.retryTimer = null;
        const work = (async () => {
          if (allowRun() !== true) {
            const at = clock().toISOString();
            job.last = { at, ok: false, code: 'gate_held', attempt: nextAttempt, retrying: false };
            await notifyRun({
              plugin: job.plugin,
              job: job.id,
              startedAt: at,
              finishedAt: at,
              status: 'skipped',
              attempt: nextAttempt,
              code: 'gate_held',
              message: null,
            });
            clearRetry(job);
            return undefined;
          }
          return execute(job, { attempt: nextAttempt, retryable: true });
        })()
          .catch((error) =>
            log.warn('job_not_run', {
              plugin: job.plugin,
              job: job.id,
              code: /** @type {{ code?: string }} */ (error)?.code ?? 'handler_failed',
            }),
          )
          .finally(() => {
            running.delete(work);
            if (job.retry !== null && job.retry.attempt > nextAttempt) {
              armRetry(job, job.retry.attempt);
            } else if (job.retry === null) {
              arm(job);
            } else {
              arm(job);
            }
          });
        running.add(work);
        return undefined;
      },
      Math.min(Math.max(delay, 0), MAX_WAIT),
    );
  }
  function wait(job) {
    job.timer = schedule(
      () => {
        job.timer = null;
        if (clock().getTime() < job.dueAt - 50) return wait(job);
        const work = (async () => {
          if (allowRun() !== true) {
            const at = clock().toISOString();
            job.last = { at, ok: false, code: 'gate_held', attempt: 1, retrying: false };
            clearRetry(job);
            await notifyRun({
              plugin: job.plugin,
              job: job.id,
              startedAt: at,
              finishedAt: at,
              status: 'skipped',
              attempt: 1,
              code: 'gate_held',
              message: null,
            });
            return undefined;
          }
          if (tickLock) {
            let won = false;
            try {
              won = await tickLock({
                job: keyOf(job.plugin, job.id),
                schedule: job.schedule,
                dueAt: job.dueAt,
              });
            } catch (error) {
              log.warn('job_tick_failed', {
                plugin: job.plugin,
                job: job.id,
                code: /** @type {{ code?: string }} */ (error)?.code ?? 'failed',
              });
              won = false;
            }
            if (!won) {
              const at = clock().toISOString();
              job.last = { at, ok: false, code: 'tick_taken', attempt: 1, retrying: false };
              clearRetry(job);
              await notifyRun({
                plugin: job.plugin,
                job: job.id,
                startedAt: at,
                finishedAt: at,
                status: 'skipped',
                attempt: 1,
                code: 'tick_taken',
                message: null,
              });
              return undefined;
            }
          }
          clearRetry(job);
          return execute(job, { attempt: 1, retryable: true });
        })()
          .catch((error) =>
            log.warn('job_not_run', {
              plugin: job.plugin,
              job: job.id,
              code: /** @type {{ code?: string }} */ (error)?.code ?? 'handler_failed',
            }),
          )
          .finally(() => {
            running.delete(work);
            if (job.retry !== null) armRetry(job, job.retry.attempt);
            else arm(job);
          });
        running.add(work);
        return undefined;
      },
      Math.min(Math.max(job.dueAt - clock().getTime(), 0), MAX_WAIT),
    );
  }

  async function execute(job, { attempt = 1, retryable = false } = {}) {
    if (job.busy)
      throw new HostError('conflict', `job ${job.id} is already running`, { reason: 'job_overlap', job: job.id });
    if (allowRun() !== true) {
      const at = clock().toISOString();
      job.last = { at, ok: false, code: 'gate_held', attempt, retrying: false };
      if (retryable) {
        await notifyRun({
          plugin: job.plugin,
          job: job.id,
          startedAt: at,
          finishedAt: at,
          status: 'skipped',
          attempt,
          code: 'gate_held',
          message: null,
        });
      }
      return undefined;
    }
    job.busy = true;
    const startedAt = clock().toISOString();
    const runId = newId();
    try {
      await notifyRun({
        id: runId,
        plugin: job.plugin,
        job: job.id,
        startedAt,
        finishedAt: null,
        status: 'running',
        attempt,
        code: null,
        message: null,
      });
      const result = await call(job.plugin, job.handler, null);
      const finishedAt = clock().toISOString();
      clearRetry(job);
      job.last = { at: finishedAt, ok: true, code: null, attempt, retrying: false };
      await notifyRun({
        id: runId,
        plugin: job.plugin,
        job: job.id,
        startedAt,
        finishedAt,
        status: 'succeeded',
        attempt,
        code: null,
        message: null,
      });
      return result;
    } catch (error) {
      const finishedAt = clock().toISOString();
      const code = /** @type {{ code?: string }} */ (error)?.code ?? 'handler_failed';
      const message = /** @type {{ message?: string }} */ (error)?.message ?? String(error);
      const retriesLeft = retryable && attempt <= retry.max;
      if (retriesLeft) {
        job.retry = { attempt: attempt + 1, nextAt: clock().getTime() + retryDelayAfter(attempt) };
      } else {
        clearRetry(job);
      }
      job.last = {
        at: finishedAt,
        ok: false,
        code,
        attempt,
        retrying: retriesLeft,
      };
      await notifyRun({
        id: runId,
        plugin: job.plugin,
        job: job.id,
        startedAt,
        finishedAt,
        status: 'failed',
        attempt,
        code,
        message,
      });
      throw error;
    } finally {
      job.busy = false;
    }
  }

  const find = (plugin, id) => {
    ensure(plugin);
    return jobs.get(keyOf(plugin, id));
  };

  return {
    attach(plugin) {
      ensure(plugin);
      attached.add(plugin);
      for (const job of jobs.values()) if (job.plugin === plugin) arm(job);
    },
    detach(plugin) {
      attached.delete(plugin);
      for (const [key, job] of [...jobs]) {
        if (job.plugin !== plugin) continue;
        stop(job);
        clearRetry(job);
        jobs.delete(key);
      }
    },
    register(plugin, id, next) {
      const job = find(plugin, id);
      if (job === undefined) throw bad(`job ${String(id)} is not declared in the manifest`, 'job_not_declared');
      const keys = next !== null && typeof next === 'object' ? Object.keys(next) : [];
      const cronOk =
        keys.length === 1 &&
        typeof next.cron === 'string' &&
        /^[^ ]+( [^ ]+){4}$/.test(next.cron) &&
        parseCron(next.cron) !== null;
      const everyOk =
        keys.length === 1 && Number.isInteger(next.every_ms) && next.every_ms >= 1000 && next.every_ms <= 86_400_000;
      if (!cronOk && !everyOk)
        throw bad('schedule must be { cron } or { every_ms } with every_ms 1000 to 86400000', 'bad_schedule');
      job.schedule = structuredClone(next);
      job.cancelled = false;
      clearRetry(job);
      arm(job);
      return null;
    },
    cancel(plugin, id) {
      const job = find(plugin, id);
      if (job === undefined) throw bad(`job ${String(id)} is not declared in the manifest`, 'job_not_declared');
      job.cancelled = true;
      stop(job);
      clearRetry(job);
      return null;
    },
    async runJob(plugin, id) {
      const job = find(plugin, id);
      if (job === undefined || job.cancelled) throw new HostError('not_found', `job ${String(id)} is not scheduled`);
      if (!isActive(plugin)) throw new HostError('unavailable', `plugin ${plugin} is not active`);
      return execute(job, { attempt: 1, retryable: false });
    },
    status: () =>
      [...jobs.values()].map((job) => ({
        plugin: job.plugin,
        id: job.id,
        schedule: { ...job.schedule },
        cancelled: job.cancelled,
        running: job.busy,
        due_at: job.dueAt === null ? null : new Date(job.dueAt).toISOString(),
        last: job.last,
        attempt: job.last?.attempt ?? job.retry?.attempt ?? null,
        retrying: job.retry !== null,
        next_retry_at: job.retry?.nextAt === undefined ? null : new Date(job.retry.nextAt).toISOString(),
      })),
    settled: async () => {
      await Promise.all([...running]);
    },
    close() {
      closed = true;
      for (const job of jobs.values()) {
        stop(job);
        clearRetry(job);
      }
    },
  };
}
