import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createTestkitAdapter } from '#sdk/conformance';
import { readManifest } from '../lib/inspect.mjs';

const IGNORED = /(^|[\\/])(node_modules|dist|\.git)([\\/]|$)/;

// One plugin in the SDK testkit host. load() replaces the running copy; the loader gives every load a fresh module.
export function createSession(dir, ctx) {
  const adapter = createTestkitAdapter();
  /** @type {import("../../types/shims/conformance.d.ts").HostHandle | null} */
  let host = null;
  let name = path.basename(dir);
  async function stop() {
    if (!host) return;
    const current = host;
    host = null;
    try {
      await current.unload(name);
    } catch {
      // the host is closed next
    }
    await current.close();
  }
  async function load() {
    await stop();
    const read = readManifest(dir);
    name = read.name;
    for (const error of read.errors) ctx.err(`error: ${error}`);
    if (!read.manifest) return false;
    host = await adapter.create();
    const result = await host.load(dir);
    if (result.state !== 'active') {
      for (const error of result.errors) ctx.err(`error: ${name}: ${error}`);
      await stop();
      return false;
    }
    ctx.out(`${name}: active (${read.manifest.capabilities.join(', ') || 'no capabilities'})`);
    return read.errors.length === 0;
  }
  async function call(handler, input) {
    if (!host) throw new Error(`${name} is not loaded`);
    try {
      ctx.out(JSON.stringify(await host.callHandler(name, handler, input)));
      return true;
    } catch (error) {
      const err = /** @type {{ code?: string, message?: string }} */ (error);
      ctx.err(`error: ${name}: ${handler} failed with ${err?.code ?? 'error'}: ${err?.message ?? ''}`);
      return false;
    } finally {
      const current = host;
      if (current) {
        for (const row of await current.audit()) {
          if (row.outcome === 'denied') ctx.err(`denied: ${row.plugin}: ${row.action} ${JSON.stringify(row.details)}`);
        }
      }
    }
  }
  return { load, call, stop };
}

export async function dev(argv, ctx) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { once: { type: 'boolean' }, call: { type: 'string' }, input: { type: 'string' } },
  });
  const dir = path.resolve(ctx.cwd, positionals[0] ?? '.');
  const session = createSession(dir, ctx);
  let ok = await session.load();
  if (ok && values.call !== undefined)
    ok = await session.call(values.call, values.input === undefined ? {} : JSON.parse(values.input));
  if (values.once || values.call !== undefined) {
    await session.stop();
    return ok ? 0 : 1;
  }
  const controller = new AbortController();
  const signal = ctx.signal ?? controller.signal;
  if (!ctx.signal) process.once('SIGINT', () => controller.abort());
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let busy = Promise.resolve();
  const watcher = fs.watch(dir, { recursive: true }, (_event, file) => {
    if (file && IGNORED.test(String(file))) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      busy = busy.then(async () => {
        ctx.out(`${path.basename(dir)}: change detected, reloading`);
        await session.load();
        ctx.out('reload finished');
      });
    }, 150);
  });
  watcher.on('error', () => {});
  ctx.out(`watching ${dir}; press Ctrl+C to stop`);
  await new Promise((resolve) => {
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  clearTimeout(timer);
  watcher.close();
  await busy;
  await session.stop();
  return 0;
}
