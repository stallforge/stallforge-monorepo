// The write gate. A hold keeps writes out (reads continue) while the instance is in maintenance mode, swapping its
// application or moving its database. Counted requests can be drained with a timeout; background work registers a
// drain function. Routes marked gateExempt pass a maintenance hold only and are never counted.
import { HttpError } from '../http/errors.mjs';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const REASON = /^[a-z][a-z_]{0,31}$/;
const MESSAGES = {
  maintenance: 'The instance is in maintenance mode. Reads still work; retry the write later.',
  swap: 'A plugin change is being applied. Retry the write in a moment.',
  cutover: 'The database is being moved. Retry the write in a moment.',
};
const noop = () => {};

/**
 * @param {{
 *   logger?: null | { info: Function, warn: Function, error: Function },
 *   drainMs?: number,
 *   retryAfterSeconds?: number,
 *   now?: () => number,
 * }} [options]
 */
export function createWriteGate({
  logger = null,
  drainMs = 10_000,
  retryAfterSeconds = 2,
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, { since: string, count: number, exemptible: boolean }>} */
  const holds = new Map();
  const active = new Set();
  const waiters = new Set();
  const drainables = new Map();

  function counted() {
    const token = {};
    active.add(token);
    return () => {
      if (!active.delete(token)) return;
      for (const wake of [...waiters]) wake(token);
    };
  }
  function refusal(reason) {
    return new HttpError('unavailable', MESSAGES[reason] ?? 'Writes are paused. Retry shortly.', {
      details: { gate: 'closed', reason, retry_after_seconds: retryAfterSeconds },
      headers: { 'retry-after': String(retryAfterSeconds) },
    });
  }
  function blockedBy(exemptRoute) {
    for (const [reason, entry] of holds) if (!(entry.exemptible && exemptRoute)) return reason;
    return null;
  }

  function hold(reason, { exemptible = false } = {}) {
    if (!REASON.test(reason)) throw new TypeError('a hold reason is lower case letters and underscores');
    const existing = holds.get(reason);
    if (existing === undefined) holds.set(reason, { since: new Date(now()).toISOString(), count: 1, exemptible });
    else existing.count += 1;
    logger?.info('write_gate_closed', { reason });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const entry = holds.get(reason);
      if (entry === undefined) return;
      entry.count -= 1;
      if (entry.count <= 0) {
        holds.delete(reason);
        logger?.info('write_gate_opened', { reason });
      }
    };
  }

  function admit(route) {
    const exempt = route?.gateExempt === true;
    if (!SAFE_METHODS.has(route.method)) {
      const reason = blockedBy(exempt);
      if (reason !== null) throw refusal(reason);
    }
    return exempt ? noop : counted();
  }

  /** @param {string} [reason] when set, only that hold blocks; otherwise any hold blocks */
  function assertWritable(reason) {
    if (reason === undefined) {
      const first = holds.keys().next();
      if (!first.done) throw refusal(first.value);
      return;
    }
    if (holds.has(reason)) throw refusal(reason);
  }

  /** @param {string} [reason] when set, true only for that hold; otherwise true if any hold exists */
  function isHeld(reason) {
    if (reason === undefined) return holds.size > 0;
    return holds.has(reason);
  }

  async function drain({ timeoutMs = drainMs } = {}) {
    const started = now();
    const waiting = new Set(active);
    const open = new Set(drainables.keys());
    let finish = () => {};
    const done = new Promise((resolve) => {
      finish = () => {
        if (waiting.size === 0 && open.size === 0) resolve(true);
      };
    });
    const onRelease = (token) => {
      waiting.delete(token);
      finish();
    };
    waiters.add(onRelease);
    for (const [name, work] of drainables) {
      Promise.resolve()
        .then(work)
        .catch((error) => logger?.warn('drain_work_failed', { work: name, error }))
        .finally(() => {
          open.delete(name);
          finish();
        });
    }
    finish();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    const ok = await Promise.race([done, timeout]);
    clearTimeout(timer);
    waiters.delete(onRelease);
    if (!ok) logger?.warn('drain_timeout', { in_flight: waiting.size, pending: [...open] });
    return { ok, inFlight: waiting.size, pending: [...open], waitedMs: now() - started };
  }

  return Object.freeze({
    hold,
    admit,
    assertWritable,
    isHeld,
    drain,
    addDrainable(name, work) {
      drainables.set(name, work);
      return () => drainables.delete(name);
    },
    inFlight: () => active.size,
    status: () => ({
      writes: holds.size === 0 ? 'open' : 'refused',
      holds: [...holds].map(([reason, entry]) => ({ reason, since: entry.since })),
      in_flight: active.size,
    }),
  });
}
