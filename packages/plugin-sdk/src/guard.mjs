// Guards every call into plugin code: timeout, block detection and a breaker without a half-open state.
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { resolveLimits } from './limits.mjs';

const CODES = new Set(errorCodes.codes.map((entry) => entry.code));
// Listed codes that say the plugin itself broke are not domain answers.
const SELF_FAILURE = new Set(['handler_failed', 'internal_error']);
const TIMEOUT = Symbol('guard-timeout');
const coded = (code, message, details) => Object.assign(new Error(message), { code, details });

export function createGuard({ limits, now = () => performance.now(), onOpen = () => {} } = {}) {
  const resolved = resolveLimits(limits);
  const states = new Map();
  const stateOf = (plugin) => {
    if (!states.has(plugin)) states.set(plugin, { open: false, reason: null, failures: 0 });
    return states.get(plugin);
  };
  const open = (plugin, reason) => {
    const state = stateOf(plugin);
    if (state.open) return;
    state.open = true;
    state.reason = reason;
    onOpen(plugin, reason);
  };
  const failed = (plugin, reason) => {
    const state = stateOf(plugin);
    state.failures += 1;
    if (state.failures >= resolved.breakerThreshold) open(plugin, reason);
  };
  return {
    limits: resolved,
    isOpen: (plugin) => stateOf(plugin).open,
    snapshot: (plugin) => ({ ...stateOf(plugin) }),
    reset: (plugin) => {
      states.delete(plugin);
    },
    async run(plugin, label, fn) {
      const state = stateOf(plugin);
      if (state.open)
        throw coded('unavailable', `plugin ${plugin} is deactivated (${state.reason}); ${label} was not called`, {
          plugin,
          reason: state.reason,
        });
      const started = now();
      let pending;
      try {
        pending = Promise.resolve(fn());
      } catch (error) {
        failed(plugin, 'throw');
        throw error;
      }
      if (now() - started > resolved.blockMs) open(plugin, 'blocked');
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(TIMEOUT), resolved.timeoutMs);
      });
      try {
        const value = await Promise.race([pending, timeout]);
        state.failures = 0;
        return value;
      } catch (error) {
        if (error === TIMEOUT) {
          failed(plugin, 'timeout');
          throw coded('handler_failed', `${label} of plugin ${plugin} did not finish in ${resolved.timeoutMs} ms`, {
            reason: 'timeout',
          });
        }
        if (typeof error?.code === 'string' && CODES.has(error.code) && !SELF_FAILURE.has(error.code))
          state.failures = 0;
        else failed(plugin, 'failure');
        throw error;
      } finally {
        clearTimeout(timer);
        pending.catch(() => {});
      }
    },
  };
}
