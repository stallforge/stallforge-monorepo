// Queue consumer loops for the worker: one poller per registered queue, concurrency one.
import { listScopes } from '../tenancy/default-scope.mjs';
import { PLATFORM_SCOPE } from '../tenancy/scope.mjs';

/**
 * @param {{
 *   queue: { reserve: Function, acknowledge: Function },
 *   store: any,
 *   log?: { warn?: Function, info?: Function },
 *   pollMs?: number,
 * }} options
 */
export function createConsumers({ queue, store, log = undefined, pollMs = 500 }) {
  /** @type {Map<string, { handler: Function, leaseMs: number, maxAttempts: number }>} */
  const handlers = new Map();
  /** @type {Set<Promise<unknown>>} */
  const inFlight = new Set();
  let running = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  let stopWait = Promise.resolve();
  /** @type {((value?: void) => void) | null} */
  const wakeStop = null;

  function register(queueName, handler, { leaseMs = 30_000, maxAttempts = 8 } = {}) {
    if (typeof queueName !== 'string' || queueName.length < 1) {
      throw new Error('queue name is required');
    }
    if (typeof handler !== 'function') throw new Error('handler must be a function');
    handlers.set(queueName, {
      handler,
      leaseMs: Math.max(1000, Number(leaseMs) || 30_000),
      maxAttempts: Math.max(1, Number(maxAttempts) || 8),
    });
    return () => handlers.delete(queueName);
  }

  async function scopes() {
    try {
      return await listScopes(store);
    } catch {
      return [PLATFORM_SCOPE];
    }
  }

  async function handleOne(queueName, entry, item, scope) {
    if (item.attempt > entry.maxAttempts) {
      await queue.acknowledge({ message_id: item.message_id, scope });
      return;
    }
    try {
      await entry.handler(item.payload, { attempt: item.attempt, message_id: item.message_id, scope });
      await queue.acknowledge({ message_id: item.message_id, scope });
    } catch (error) {
      log?.warn?.('consumer_handler_failed', {
        queue: queueName,
        message_id: item.message_id,
        attempt: item.attempt,
        error,
      });
      // Leave the reservation so the lease expires and the item is redelivered.
    }
  }

  async function pollOnce() {
    if (!running || handlers.size === 0) return;
    for (const [queueName, entry] of handlers) {
      if (!running) return;
      for (const scope of await scopes()) {
        if (!running) return;
        const batch = await queue.reserve({
          queue: queueName,
          scope,
          max: 1,
          visibility_seconds: Math.ceil(entry.leaseMs / 1000),
        });
        for (const item of batch) {
          if (!running) return;
          const work = handleOne(queueName, entry, item, scope).finally(() => inFlight.delete(work));
          inFlight.add(work);
          await work;
        }
      }
    }
  }

  function schedule() {
    if (!running) return;
    timer = setTimeout(() => {
      timer = null;
      const turn = pollOnce()
        .catch((error) => log?.warn?.('consumer_poll_failed', { error }))
        .finally(() => {
          if (running) schedule();
          else wakeStop?.();
        });
      stopWait = turn;
    }, pollMs);
    timer.unref?.();
  }

  function start() {
    if (running) return;
    running = true;
    schedule();
  }

  async function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await stopWait.catch(() => undefined);
    await Promise.allSettled([...inFlight]);
  }

  return {
    register,
    start,
    stop,
    get size() {
      return handlers.size;
    },
    /** @deprecated test helper */
    _handlers: handlers,
  };
}
