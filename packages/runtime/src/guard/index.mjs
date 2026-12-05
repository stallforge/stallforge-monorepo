// The kernel guard around every call into plugin code (activate, handlers, routes, webhooks, jobs, events). It is the SDK guard
// (timeout, a synchronous part over the block limit, a breaker without half-open) plus: bookkeeping of which plugins have work
// in flight, the timer attribution context, and a loop sampler for blocks that happen after an await. A breaker that opens
// calls onOpen once, after the current call has finished; the caller deactivates the plugin.
import { createGuard } from '#sdk/host-contract';
import { createLoopWatch } from './loop-watch.mjs';

const STRIKE_WINDOW_MS = 60_000;

export const DATABASE_CALL_DEFAULT_MS = 30_000;

/** @param {any} options */
export function createKernelGuard({
  limits,
  timers = null,
  onOpen = () => {},
  log = null,
  loop = {},
  now = () => performance.now(),
  exempt = () => false,
}) {
  const inflight = new Map();
  const touched = new Set();
  const forced = new Map();
  const strikes = new Map();
  const seen = new Set();
  const base = createGuard({ limits, now, onOpen: (plugin, reason) => announce(plugin, reason) });
  const isExempt = (plugin) => {
    try {
      return exempt(plugin) === true;
    } catch {
      return false;
    }
  };

  function announce(plugin, reason) {
    log?.warn('plugin_breaker_open', { plugin, reason });
    Promise.resolve()
      .then(() => onOpen(plugin, reason))
      .catch((error) => log?.error('breaker_handler_failed', { plugin, error }));
  }
  const isOpen = (plugin) => !isExempt(plugin) && (forced.has(plugin) || base.isOpen(plugin));
  const unavailable = (plugin, reason) =>
    Object.assign(new Error(`plugin ${plugin} is deactivated (${reason})`), {
      code: 'unavailable',
      details: { plugin, reason },
    });

  function run(plugin, label, fn) {
    seen.add(plugin);
    if (!isExempt(plugin) && forced.has(plugin)) return Promise.reject(unavailable(plugin, forced.get(plugin)));
    inflight.set(plugin, (inflight.get(plugin) ?? 0) + 1);
    touched.add(plugin);
    let work;
    try {
      const body = timers === null ? fn : () => timers.runAs(plugin, fn);
      work = Promise.resolve(isExempt(plugin) ? body() : base.run(plugin, label, body));
    } catch (error) {
      work = Promise.reject(error);
    }
    const done = () => {
      touched.add(plugin);
      const left = (inflight.get(plugin) ?? 1) - 1;
      if (left <= 0) inflight.delete(plugin);
      else inflight.set(plugin, left);
    };
    work.then(done, done);
    return work;
  }

  /** A stall whose culprit is inferred, not measured: blame needs a single candidate and a long or repeated stall. */
  function attribute(names, ms) {
    const candidates = names.filter((name) => !isExempt(name));
    if (candidates.length !== 1) {
      if (names.length === 1 && isExempt(names[0])) {
        log?.warn('loop_stall_exempt', { plugin: names[0], ms });
        return false;
      }
      log?.warn('loop_stall_unattributed', { ms, plugins: names });
      return false;
    }
    const [plugin] = candidates;
    if (isOpen(plugin)) return false;
    const at = Date.now();
    const recent = (strikes.get(plugin) ?? []).filter((time) => at - time < STRIKE_WINDOW_MS);
    recent.push(at);
    strikes.set(plugin, recent);
    if (ms < base.limits.blockMs * 4 && recent.length < 2) {
      log?.warn('loop_stall_suspected', { plugin, ms });
      return false;
    }
    forced.set(plugin, 'blocked');
    log?.warn('plugin_blocked_loop', { plugin, ms });
    announce(plugin, 'blocked');
    return true;
  }

  const watch =
    loop === false
      ? null
      : createLoopWatch({
          blockMs: base.limits.blockMs,
          intervalMs: loop.intervalMs,
          now,
          active: () => {
            const names = new Set([...inflight.keys(), ...touched]);
            touched.clear();
            return [...names];
          },
          onStall: (names, ms) => attribute(names, ms),
        });

  const snapshot = (plugin) =>
    forced.has(plugin)
      ? { open: true, reason: forced.get(plugin), failures: base.snapshot(plugin).failures }
      : base.snapshot(plugin);
  return {
    limits: base.limits,
    run,
    isOpen,
    isExempt,
    snapshot,
    attribute,
    reset(plugin) {
      forced.delete(plugin);
      strikes.delete(plugin);
      base.reset(plugin);
    },
    states: () =>
      [...seen].sort().map((plugin) => {
        const state = snapshot(plugin);
        return { plugin, state: state.open ? 'open' : 'closed', reason: state.reason, failures: state.failures };
      }),
    start: () => watch?.start(),
    close: () => watch?.stop(),
  };
}
