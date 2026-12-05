// Small helpers for tests of plugins and of the host. A fuller test kit comes later.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHost } from './host-fake.mjs';
import { SDK_VERSION } from './loader.mjs';
import { createLoopbackTransport } from './transport-loopback.mjs';

export function createFixture(options = {}) {
  const host = createHost(options);
  return { host, transport: createLoopbackTransport(host) };
}

export function baseManifest(extra = {}) {
  return {
    manifest_version: 0,
    name: 'probe',
    version: '0.1.0',
    license: 'Apache-2.0',
    type: 'example',
    sdk: `^${SDK_VERSION}`,
    capabilities: [],
    ...extra,
  };
}

// Writes plugin.json and any other files into a new folder under the system temp folder.
export function makePluginDir({ manifest, files = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-'));
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

// Watches setTimeout and setInterval. A timer that was created and neither cleared nor fired is a raw timer.
export function trackTimers() {
  const original = {
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval,
    clearTimeout: globalThis.clearTimeout,
    clearInterval: globalThis.clearInterval,
  };
  const live = new Set();
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const handle = original.setTimeout(
      (...args) => {
        live.delete(handle);
        return fn(...args);
      },
      ms,
      ...rest,
    );
    live.add(handle);
    return handle;
  };
  globalThis.setInterval = (...args) => {
    const handle = original.setInterval(...args);
    live.add(handle);
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    live.delete(handle);
    return original.clearTimeout(handle);
  };
  globalThis.clearInterval = (handle) => {
    live.delete(handle);
    return original.clearInterval(handle);
  };
  return {
    liveCount: () => live.size,
    // Stops every leftover timer so a failing test does not hang, then puts the globals back.
    finish() {
      const leftover = live.size;
      for (const handle of live) {
        original.clearTimeout(handle);
        original.clearInterval(handle);
      }
      live.clear();
      Object.assign(globalThis, original);
      return leftover;
    },
  };
}

// Runs fn and fails when it leaves a raw timer behind.
export async function withTimerCheck(fn) {
  const tracker = trackTimers();
  let leftover;
  try {
    await fn();
  } finally {
    leftover = tracker.finish();
  }
  if (leftover > 0)
    throw new Error(`the plugin left ${leftover} raw timer(s) running; use the jobs declared in the manifest`);
}
