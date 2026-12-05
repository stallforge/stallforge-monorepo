// Scheduled work. The manifest declares jobs; the host owns the timers (interval or cron) and runs the named handler through
// the guarded call path. A job never overlaps itself, timers never keep the process alive, and a detached plugin loses its jobs.
import { clearTimeout as clearNative, setTimeout as setNative } from 'node:timers';
import { nextCron, parseCron } from './cron.mjs';
import { bad, HostError } from './errors.mjs';

const MAX_WAIT = 2 ** 31 - 1;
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
}) {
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
          dueAt: null,
          last: null,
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
  function wait(job) {
    job.timer = schedule(
      () => {
        job.timer = null;
        if (clock().getTime() < job.dueAt - 50) return wait(job);
        const work = (async () => {
          if (allowRun() !== true) {
            job.last = { at: clock().toISOString(), ok: false, code: 'gate_held' };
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
              job.last = { at: clock().toISOString(), ok: false, code: 'tick_taken' };
              return undefined;
            }
          }
          return execute(job);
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
            arm(job);
          });
        running.add(work);
        return undefined;
      },
      Math.min(Math.max(job.dueAt - clock().getTime(), 0), MAX_WAIT),
    );
  }

  async function execute(job) {
    if (job.busy)
      throw new HostError('conflict', `job ${job.id} is already running`, { reason: 'job_overlap', job: job.id });
    if (allowRun() !== true) {
      job.last = { at: clock().toISOString(), ok: false, code: 'gate_held' };
      return undefined;
    }
    job.busy = true;
    try {
      const result = await call(job.plugin, job.handler, null);
      job.last = { at: clock().toISOString(), ok: true, code: null };
      return result;
    } catch (error) {
      job.last = {
        at: clock().toISOString(),
        ok: false,
        code: /** @type {{ code?: string }} */ (error)?.code ?? 'handler_failed',
      };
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
      arm(job);
      return null;
    },
    cancel(plugin, id) {
      const job = find(plugin, id);
      if (job === undefined) throw bad(`job ${String(id)} is not declared in the manifest`, 'job_not_declared');
      job.cancelled = true;
      stop(job);
      return null;
    },
    async runJob(plugin, id) {
      const job = find(plugin, id);
      if (job === undefined || job.cancelled) throw new HostError('not_found', `job ${String(id)} is not scheduled`);
      if (!isActive(plugin)) throw new HostError('unavailable', `plugin ${plugin} is not active`);
      return execute(job);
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
      })),
    settled: async () => {
      await Promise.all([...running]);
    },
    close() {
      closed = true;
      for (const job of jobs.values()) stop(job);
    },
  };
}
