// The stable fetch handler and the gated application swap. The server holds this object for ever; replace() builds and
// warms a new application while the old one keeps serving reads, then swaps the reference, waits for the old one to be
// idle and runs the caller's cleanup (plugin disposal) before the gate lifts. A failure before the swap keeps the old one.
const API_CODES = {
  busy: 'conflict',
  drain_timeout: 'unavailable',
  build_failed: 'internal_error',
  warm_failed: 'internal_error',
};

export class SwapError extends Error {
  /** @param {keyof typeof API_CODES} code @param {string} message @param {{ details?: object, cause?: unknown }} [options] */
  constructor(code, message, { details, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SwapError';
    this.code = code;
    this.apiCode = API_CODES[code];
    this.details = details ?? null;
  }
}

/**
 * @param {{
 *   buildApp: (state?: object) => Promise<{ layer: { fetch: Function }, routeCount?: number }> | { layer: { fetch: Function }, routeCount?: number },
 *   gate: { hold: Function, drain: Function },
 *   logger?: null | { info: Function, warn: Function, error: Function },
 *   drainMs?: number,
 *   warmPath?: string,
 * }} options
 */
export function createAppSwap({ buildApp, gate, logger = null, drainMs = 10_000, warmPath = '/health/live' }) {
  let counter = 0;
  /** @type {null | { app: { layer: { fetch: Function }, routeCount?: number }, generation: number, inFlight: number, waiters: Set<Function> }} */
  let current = null;
  let replacing = false;

  /** @param {{ layer: { fetch: Function }, routeCount?: number }} app */
  const entryFor = (app) => {
    counter += 1;
    return { app, generation: counter, inFlight: 0, waiters: new Set() };
  };
  /** @param {NonNullable<typeof current>} entry @param {number} timeoutMs */
  const idle = (entry, timeoutMs) =>
    new Promise((resolve) => {
      if (entry.inFlight === 0) {
        resolve(true);
        return;
      }
      const wake = () => {
        clearTimeout(timer);
        entry.waiters.delete(wake);
        resolve(true);
      };
      const timer = setTimeout(() => {
        entry.waiters.delete(wake);
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      entry.waiters.add(wake);
    });

  function fetch(request, env) {
    if (current === null) return Promise.reject(new SwapError('build_failed', 'no application is installed'));
    const entry = current;
    entry.inFlight += 1;
    const done = () => {
      entry.inFlight -= 1;
      if (entry.inFlight === 0) for (const wake of [...entry.waiters]) wake();
    };
    return Promise.resolve()
      .then(() => entry.app.layer.fetch(request, env))
      .finally(done);
  }

  /** @param {{ layer: { fetch: Function }, routeCount?: number }} app */
  async function warm(app) {
    const response = await app.layer.fetch(new Request(`http://warm.invalid${warmPath}`));
    await response.arrayBuffer().catch(() => undefined);
    if (response.status >= 500) throw new SwapError('warm_failed', `the warm-up request answered ${response.status}`);
  }

  async function install(state = {}) {
    current = entryFor(await buildApp(state));
    return current.generation;
  }

  /**
   * @param {{
   *   state?: object,
   *   prepare?: () => unknown | Promise<unknown>,
   *   compensate?: (prepared: unknown) => unknown | Promise<unknown>,
   *   afterSwap?: (prepared: unknown) => unknown | Promise<unknown>,
   * }} [options]
   */
  async function replace({ state = {}, prepare, compensate, afterSwap } = {}) {
    if (current === null) throw new SwapError('build_failed', 'install an application before replacing it');
    if (replacing) throw new SwapError('busy', 'another application swap is running');
    replacing = true;
    const release = gate.hold('swap');
    const started = performance.now();
    try {
      const drained = await gate.drain({ timeoutMs: drainMs });
      if (!drained.ok) {
        throw new SwapError('drain_timeout', `in-flight work did not finish within ${drainMs} ms`, {
          details: drained,
        });
      }
      const prepared = prepare === undefined ? undefined : await prepare();
      let next;
      try {
        next = await buildApp(state);
        await warm(next);
      } catch (error) {
        if (compensate !== undefined) {
          await Promise.resolve()
            .then(() => compensate(prepared))
            .catch((failure) => logger?.error('swap_compensation_failed', { error: failure }));
        }
        if (error instanceof SwapError) throw error;
        const failure = /** @type {{ message?: unknown }} */ (error);
        throw new SwapError(
          'build_failed',
          `the new application could not be built: ${String(failure?.message ?? error)}`,
          {
            cause: error,
          },
        );
      }
      const previous = current;
      current = entryFor(next);
      const oldIdle = await idle(previous, drainMs);
      if (!oldIdle) logger?.warn('old_app_not_idle', { generation: previous.generation, in_flight: previous.inFlight });
      /** @type {null | { ok: true, value: unknown } | { ok: false, error: string }} */
      let after = null;
      if (afterSwap !== undefined) {
        try {
          after = { ok: true, value: await afterSwap(prepared) };
        } catch (error) {
          const failure = /** @type {{ message?: unknown }} */ (error);
          after = { ok: false, error: String(failure?.message ?? error) };
          logger?.error('swap_after_failed', { error });
        }
      }
      const ms = Math.round(performance.now() - started);
      logger?.info('app_swapped', { generation: current.generation, routes: next.routeCount ?? null, ms });
      return {
        generation: current.generation,
        previousGeneration: previous.generation,
        routes: next.routeCount ?? null,
        drained,
        oldIdle,
        after,
        ms,
      };
    } finally {
      release();
      replacing = false;
    }
  }

  return Object.freeze({
    fetch,
    install,
    replace,
    busy: () => replacing,
    current: () => ({
      generation: current?.generation ?? 0,
      routeCount: current?.app.routeCount ?? null,
      layer: current?.app.layer ?? null,
    }),
  });
}
