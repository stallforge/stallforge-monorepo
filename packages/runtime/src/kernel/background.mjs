// Background work for the kernel: relay, cache poller and housekeeping timers.
import { WorkerRefusal } from '../worker/preconditions.mjs';

export function jobsMode(config) {
  return config.jobs ?? 'inline';
}

/**
 * @param {{
 *   services: any,
 *   store: any,
 *   config: any,
 *   gate: { isHeld: (reason?: string) => boolean },
 *   logger?: any,
 * }} options
 */
export function createBackground({ services, store, config, gate, logger = null }) {
  if (jobsMode(config) === 'worker' && config.cachePollMs === 0) {
    throw new WorkerRefusal('the worker needs shared cache invalidation polling; set the cache poll interval above 0');
  }

  let started = false;
  let forced = false;
  /** @type {ReturnType<typeof setInterval>[]} */
  const timers = [];
  let inFlight = Promise.resolve();
  /** @type {number | null} */
  let lastTickAt = null;
  /** @type {number | null} */
  let startedAt = null;
  /** @type {unknown} */
  let lastError = null;
  /** @type {any} */
  let consumers = null;

  function enabled() {
    const mode = jobsMode(config);
    if (mode === 'inline') return true;
    if (mode === 'worker') return forced;
    return mode === 'inline';
  }

  function allowRun() {
    return enabled() && !gate.isHeld();
  }

  async function tick() {
    if (!allowRun()) return;
    const work = async () => {
      try {
        await services.relay.tick?.();
        lastTickAt = Date.now();
        lastError = null;
      } catch (error) {
        lastError = error;
        logger?.warn?.('background_relay_failed', { error });
      }
      for (const [name, fn] of Object.entries(services.housekeeping ?? {})) {
        try {
          await fn();
        } catch (error) {
          logger?.warn?.('background_housekeeping_failed', { name, error });
        }
      }
      try {
        await services.jobRuns?.prune?.();
      } catch (error) {
        logger?.warn?.('background_housekeeping_failed', { name: 'jobRunsPrune', error });
      }
    };
    inFlight = inFlight.then(work, work);
    await inFlight;
  }

  function start({ force = false } = {}) {
    if (force) forced = true;
    if (!enabled()) return;
    if (started) return;
    started = true;
    startedAt = Date.now();
    services.relay.start?.();
    if (store.kind === 'postgres') services.sharedCache.start?.();
    consumers?.start?.();
    const timer = setInterval(() => {
      tick().catch(() => undefined);
    }, config.backgroundMs ?? 1000);
    timer.unref?.();
    timers.push(timer);
  }

  async function stop() {
    for (const timer of timers) clearInterval(timer);
    timers.length = 0;
    started = false;
    startedAt = null;
    forced = false;
    await consumers?.stop?.();
    await services.relay.stop?.();
    await services.sharedCache.stop?.();
    await inFlight;
  }

  return {
    start,
    stop,
    enabled,
    forced: () => forced,
    allowRun,
    status: () => ({ running: started, forced, lastTickAt, lastError, startedAt }),
    get consumers() {
      return consumers;
    },
    setConsumers(next) {
      consumers = next;
    },
  };
}
