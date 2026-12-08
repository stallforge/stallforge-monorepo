// Live plugin instances: a fresh module import per load, the capability facade with audited denials, handler calls by
// exported name through plain-data checks, and an awaited dispose with a cap. Calls into a plugin run under the guard.
import { pathToFileURL } from 'node:url';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { assertPlain, buildFacade, createLoopbackTransport } from '#sdk';
import { LoadRefusal } from './result.mjs';

const LISTED = new Set(errorCodes.codes.map((item) => item.code));
let importCounter = 0;
/** @param {any} error */
const messageOf = (error) => String(error?.message ?? error?.code ?? 'error').slice(0, 300);

export class PluginCallError extends Error {
  /** @param {string} code @param {string} message @param {object | null} [details] */
  constructor(code, message, details = null) {
    super(message);
    this.name = 'PluginCallError';
    this.code = code;
    this.details = details;
  }
}

/** Anything thrown by or about a plugin becomes an error whose code is on the closed list. */
export function plainError(error) {
  const code = typeof error?.code === 'string' && LISTED.has(error.code) ? error.code : 'handler_failed';
  let details = null;
  if (error?.details !== undefined && error.details !== null) {
    try {
      assertPlain(error.details);
      details = JSON.parse(JSON.stringify(error.details));
    } catch {
      details = null;
    }
  }
  return new PluginCallError(code, messageOf(error), details);
}

export function plainCopy(value, label) {
  assertPlain(value, label);
  return JSON.parse(JSON.stringify(value));
}

/** Races work against a timer. The work keeps running when the timer wins; its late failure is swallowed. */
export function timeoutAfter(ms, work, onTimeout) {
  let timer;
  work.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** The default guard: only the per-call timeout. The guard plan passes a full guard with a breaker instead. */
export function createTimeoutGuard({ limits }) {
  return {
    limits,
    isOpen: () => false,
    run(plugin, label, fn) {
      let work;
      try {
        work = Promise.resolve(fn());
      } catch (error) {
        return Promise.reject(error);
      }
      return timeoutAfter(limits.timeoutMs, work, () =>
        Object.assign(new Error(`${label} did not answer within ${limits.timeoutMs} ms`), {
          code: 'handler_failed',
          details: { reason: 'timeout', plugin },
        }),
      );
    },
  };
}

const namedHandlers = (manifest) => [
  ...(manifest.routes ?? []).map((route) => ['routes', route.handler]),
  ...(manifest.webhooks ?? []).map((hook) => ['webhooks', hook.handler]),
  ...(manifest.jobs ?? []).map((job) => ['jobs', job.handler]),
];

const defaultInvoke = async (plugin, qualified) => {
  throw Object.assign(new Error(`no host area is attached for ${qualified}`), {
    code: 'unavailable',
    details: { plugin },
  });
};

/**
 * @param {{
 *   audit: { recordNow(entry: object): Promise<unknown> },
 *   guard: { run(plugin: string, label: string, fn: () => Promise<unknown>): Promise<unknown>, isExempt?: (plugin: string) => boolean },
 *   limits: { disposeMs: number },
 *   log: { error(event: string, fields?: object): void, warn(event: string, fields?: object): void },
 *   invoke?: (plugin: string, qualified: string, args?: unknown) => Promise<unknown>,
 *   timerCount?: (name: string) => number,
 *   onDetached?: (name: string, reason: string) => unknown | Promise<unknown>,
 * }} opts
 */
export function createInstances({
  audit,
  guard,
  limits,
  log,
  invoke = defaultInvoke,
  timerCount = /** @type {(name: string) => number} */ (() => 0),
  onDetached = /** @type {(name: string, reason: string) => Promise<void>} */ (async () => {}),
  childRunner = null,
}) {
  const live = new Map();
  const waiting = new Set();
  let loads = 0;
  let leaked = false;
  const transport = createLoopbackTransport({ invoke });

  // The audit row is written before the rejection reaches the plugin: every facade call waits for pending denial writes.
  function denied(plugin, denial) {
    const write = audit
      .recordNow({
        actor: { type: 'plugin', id: plugin },
        action: 'capability.denied',
        target: denial.method,
        outcome: 'denied',
        details: { capability: denial.capability, method: denial.method },
      })
      .catch((error) => log.error('audit_write_failed', { plugin, error: messageOf(error) }))
      .finally(() => waiting.delete(write));
    waiting.add(write);
  }

  function recordDenied(plugin, denial) {
    denied(plugin, denial);
  }

  function facadeFor(manifest) {
    const base = buildFacade({ manifest, transport, onDenied: (denial) => denied(manifest.name, denial) });
    const areas = {};
    for (const [area, methods] of Object.entries(base)) {
      areas[area] = Object.freeze(
        Object.fromEntries(
          Object.entries(methods).map(([method, call]) => [
            method,
            async (...args) => {
              try {
                return await call(...args);
              } finally {
                if (waiting.size > 0) await Promise.all([...waiting]);
              }
            },
          ]),
        ),
      );
    }
    return Object.freeze(areas);
  }

  const proxyHandlers = (session) =>
    Object.fromEntries(
      session.handlerNames().map((handler) => [handler, (input) => session.callHandler(handler, input)]),
    );

  /** Spawns the child and waits until it has loaded the bundle and listed its handlers. Nothing is swapped yet. */
  async function prepareChild({ name, manifest, file }) {
    if (childRunner === null)
      throw new LoadRefusal(
        name,
        'precondition_failed',
        'child_runner_missing',
        'the child-process runner is not attached to this loader',
      );
    const session = childRunner.launch({ name, manifest, bundleFile: file });
    try {
      await session.start({ activate: false });
    } catch (error) {
      await session.stop().catch(() => {});
      throw new LoadRefusal(
        name,
        'handler_failed',
        'import_failed',
        `the entry failed to load in the child process: ${messageOf(error)}`,
      );
    }
    for (const [where, handler] of namedHandlers(manifest))
      if (!session.handlerNames().includes(handler)) {
        await session.stop().catch(() => {});
        throw new LoadRefusal(
          name,
          'handler_failed',
          'import_failed',
          `the handler "${handler}" named in ${where} is not exported by the entry`,
        );
      }
    return session;
  }

  async function attachChild({ name, manifest, file, prepared }) {
    const session = prepared ?? (await prepareChild({ name, manifest, file }));
    // Swap point: the old child, when there is one, is disposed and killed only now that the new one is ready.
    if (live.has(name)) await detach(name, { reason: 'upgrade' });
    const record = {
      name,
      manifest,
      mod: null,
      handlers: proxyHandlers(session),
      ctx: null,
      child: session,
      state: 'attached',
    };
    live.set(name, record);
    try {
      await guard.run(name, 'activate', () => session.activate());
    } catch (error) {
      const timedOut = error?.details?.reason === 'timeout';
      await detach(name, { reason: 'activate_failed' });
      throw new LoadRefusal(
        name,
        'handler_failed',
        timedOut ? 'activate_timeout' : 'activate_failed',
        `activate failed: ${messageOf(error)}`,
      );
    }
    record.state = 'active';
    return record;
  }

  async function detach(name, { reason = 'operator' } = {}) {
    const record = live.get(name);
    if (record === undefined) return { state: 'absent', errors: [] };
    record.state = 'detaching';
    const errors = [];
    if (record.child) {
      const session = record.child;
      try {
        await timeoutAfter(limits.disposeMs, session.dispose(), () =>
          Object.assign(new Error('dispose did not finish in time'), { code: 'dispose_timeout' }),
        );
      } catch (error) {
        const err = /** @type {{ code?: string }} */ (error);
        errors.push(err.code === 'dispose_timeout' ? 'dispose_timeout' : `dispose failed: ${messageOf(error)}`);
      }
      try {
        await session.stop();
      } catch (error) {
        errors.push(`child stop failed: ${messageOf(error)}`);
      }
      try {
        await onDetached(name, reason);
      } catch (error) {
        errors.push(`detach hook failed: ${messageOf(error)}`);
      }
      live.delete(name);
      return { state: errors.length > 0 ? 'dispose_failed' : 'disposed', errors };
    }
    const dispose = record.mod?.default?.dispose;
    if (typeof dispose === 'function') {
      const work = Promise.resolve().then(() => dispose.call(record.mod.default));
      try {
        await timeoutAfter(limits.disposeMs, work, () =>
          Object.assign(new Error('dispose did not finish in time'), { code: 'dispose_timeout' }),
        );
      } catch (error) {
        const err = /** @type {{ code?: string }} */ (error);
        errors.push(err.code === 'dispose_timeout' ? 'dispose_timeout' : `dispose failed: ${messageOf(error)}`);
      }
    }
    try {
      await onDetached(name, reason);
    } catch (error) {
      errors.push(`detach hook failed: ${messageOf(error)}`);
    }
    const timers = timerCount(name);
    if (timers > 0 || errors.includes('dispose_timeout')) {
      leaked = true;
      errors.push(`left ${timers} timers or handles behind`);
      await audit
        .recordNow({
          actor: { type: 'system' },
          action: 'plugin.leak',
          target: `plugin:${name}`,
          outcome: 'failure',
          details: { name, timers, errors },
        })
        .catch(() => {});
      log.warn('plugin_leak', { plugin: name, timers, errors });
    }
    live.delete(name);
    return { state: errors.length > 0 ? 'dispose_failed' : 'disposed', errors };
  }

  async function attach({ name, manifest, file, sha256, trust = null, prepared = null }) {
    if (trust === 'unreviewed') return attachChild({ name, manifest, file, prepared });
    /** @type {any} */
    let mod = null;
    /** @type {Record<string, Function>} */
    let handlers = {};
    if (file !== null) {
      loads += 1;
      importCounter += 1;
      try {
        // A new query string gives a new module instance, so a new load never runs code from an earlier one.
        mod = await import(`${pathToFileURL(file).href}?sha=${sha256}&load=${importCounter}`);
      } catch (error) {
        throw new LoadRefusal(
          name,
          'handler_failed',
          'import_failed',
          `the entry failed to import: ${messageOf(error)}`,
        );
      }
      if (typeof mod.default?.activate !== 'function')
        throw new LoadRefusal(
          name,
          'handler_failed',
          'import_failed',
          'the entry has no default export with an activate function',
        );
      handlers = mod.handlers ?? {};
      for (const [where, handler] of namedHandlers(manifest)) {
        if (typeof handlers[handler] !== 'function')
          throw new LoadRefusal(
            name,
            'handler_failed',
            'import_failed',
            `the handler "${handler}" named in ${where} is not exported by the entry`,
          );
      }
    }
    const ctx = Object.freeze({ sdk: facadeFor(manifest), plugin: Object.freeze({ name, version: manifest.version }) });
    const record = { name, manifest, mod, handlers, ctx, state: 'attached' };
    live.set(name, record);
    if (mod !== null) {
      try {
        await guard.run(name, 'activate', () => mod.default.activate(ctx));
      } catch (error) {
        const err = /** @type {{ details?: { reason?: string } }} */ (error);
        const timedOut = err?.details?.reason === 'timeout';
        await detach(name, { reason: 'activate_failed' });
        throw new LoadRefusal(
          name,
          'handler_failed',
          timedOut ? 'activate_timeout' : 'activate_failed',
          `activate failed: ${messageOf(error)}`,
        );
      }
    }
    record.state = 'active';
    return record;
  }

  async function callHandler(name, handler, input = null, options = {}) {
    const record = live.get(name);
    if (record === undefined || record.state !== 'active')
      throw new PluginCallError('unavailable', `plugin ${name} is not active`, { plugin: name });
    if (typeof record.handlers[handler] !== 'function')
      throw new PluginCallError('unknown_handler', `plugin ${name} does not export the handler ${String(handler)}`, {
        plugin: name,
      });
    let sent;
    try {
      sent = plainCopy(input, '$input');
    } catch (error) {
      throw plainError(error);
    }
    const exempt = typeof guard.isExempt === 'function' && guard.isExempt(name) === true;
    const { DATABASE_CALL_DEFAULT_MS } = await import('../guard/index.mjs');
    const timeoutMs = exempt
      ? Number.isFinite(options.timeoutMs)
        ? options.timeoutMs
        : DATABASE_CALL_DEFAULT_MS
      : undefined;
    let result;
    try {
      const work = () => guard.run(name, `handler ${handler}`, () => record.handlers[handler](sent, record.ctx));
      result =
        timeoutMs === undefined
          ? await work()
          : await timeoutAfter(timeoutMs, work(), () =>
              Object.assign(new Error(`handler ${handler} did not answer within ${timeoutMs} ms`), {
                code: 'unavailable',
                details: { reason: 'timeout', plugin: name, timeoutMs },
              }),
            );
    } catch (error) {
      throw plainError(error);
    }
    try {
      return plainCopy(result === undefined ? null : result, '$result');
    } catch (error) {
      throw plainError(error);
    }
  }

  return {
    attach,
    detach,
    callHandler,
    prepareChild,
    recordDenied,
    children: () =>
      [...live.values()]
        .filter((record) => record.child)
        .map((record) => ({ name: record.name, ...record.child.stats() })),
    get: (name) => live.get(name),
    has: (name) => live.has(name),
    names: () => [...live.keys()],
    loads: () => loads,
    leaked: () => leaked,
    settled: async () => {
      await Promise.all([...waiting]);
    },
    declares: (name, capability) => live.get(name)?.manifest.capabilities.includes(capability) === true,
  };
}
