// Samples the event loop. When a sample arrives later than its interval by at least the block limit, the loop was blocked;
// active() names the plugins that had guarded work since the last sample and onStall decides what to do with them.
import { clearInterval as clearNative, setInterval as setNative } from 'node:timers';

export function createLoopWatch({ blockMs, intervalMs = 25, active, onStall, now = () => performance.now() }) {
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  let last = 0;
  function tick() {
    const at = now();
    const lag = at - last - intervalMs;
    last = at;
    const names = active();
    if (lag >= blockMs) onStall(names, Math.round(lag));
  }
  return {
    start() {
      if (timer !== null) return;
      last = now();
      timer = setNative(tick, intervalMs);
      timer?.unref();
    },
    stop() {
      if (timer !== null) clearNative(timer);
      timer = null;
    },
    tick,
  };
}
