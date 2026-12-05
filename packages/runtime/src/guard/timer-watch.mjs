// Attributes timers to plugins. While installed, the global timer functions remember the timers created inside plugin code
// (inside runAs), so a plugin that leaves one running after dispose is noticed. Host timers use node:timers and are never seen.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  clearInterval as clearNativeInterval,
  clearTimeout as clearNativeTimeout,
  setInterval as nativeSetInterval,
  setTimeout as nativeSetTimeout,
} from 'node:timers';
import { promisify } from 'node:util';

export function createTimerWatch() {
  const who = new AsyncLocalStorage();
  const live = new Map();
  let installs = 0;
  /** @type {any} */
  let saved = null;

  const track = (plugin, handle) => {
    if (!live.has(plugin)) live.set(plugin, new Set());
    live.get(plugin).add(handle);
    return handle;
  };
  const untrack = (handle) => {
    for (const set of live.values()) set.delete(handle);
  };

  function install() {
    installs += 1;
    if (installs > 1) return;
    saved = {
      setTimeout: globalThis.setTimeout,
      setInterval: globalThis.setInterval,
      clearTimeout: globalThis.clearTimeout,
      clearInterval: globalThis.clearInterval,
    };
    /** @this {any} */
    const timeout = function (fn, ms, ...args) {
      const base = saved?.setTimeout ?? nativeSetTimeout;
      const plugin = who.getStore();
      if (plugin === undefined || typeof fn !== 'function') return base.call(this, fn, ms, ...args);
      const handle = base.call(
        this,
        (...rest) => {
          untrack(handle);
          return fn(...rest);
        },
        ms,
        ...args,
      );
      return track(plugin, handle);
    };
    /** @this {any} */
    const interval = function (fn, ms, ...args) {
      const base = saved?.setInterval ?? nativeSetInterval;
      const plugin = who.getStore();
      const handle = base.call(this, fn, ms, ...args);
      return plugin === undefined || typeof fn !== 'function' ? handle : track(plugin, handle);
    };
    const custom = saved.setTimeout[promisify.custom];
    if (custom !== undefined) Object.defineProperty(timeout, promisify.custom, { value: custom });
    globalThis.setTimeout = /** @type {typeof setTimeout} */ (/** @type {any} */ (timeout));
    globalThis.setInterval = /** @type {typeof setInterval} */ (/** @type {any} */ (interval));
    globalThis.clearTimeout = (handle) => {
      untrack(handle);
      return (saved?.clearTimeout ?? clearNativeTimeout)(handle);
    };
    globalThis.clearInterval = (handle) => {
      untrack(handle);
      return (saved?.clearInterval ?? clearNativeInterval)(handle);
    };
  }

  function uninstall() {
    installs = Math.max(0, installs - 1);
    if (installs === 0 && saved !== null) {
      const restore = saved;
      saved = null;
      Object.assign(globalThis, restore);
    }
  }

  /** The number of live timers of a plugin, after clearing them: the loader asks once per detach. */
  function take(plugin) {
    const set = live.get(plugin);
    const count = set?.size ?? 0;
    for (const handle of set ?? []) {
      clearNativeTimeout(handle);
      clearNativeInterval(handle);
    }
    live.delete(plugin);
    return count;
  }

  return {
    runAs: (plugin, fn) => who.run(plugin, fn),
    install,
    uninstall,
    take,
    count: (plugin) => live.get(plugin)?.size ?? 0,
    installed: () => installs > 0,
  };
}
