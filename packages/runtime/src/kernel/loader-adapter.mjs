// The loader factory of the kernel assembly. It joins the real plugin loader, the host areas and the data backend behind the
// four-method seam the assembly expects, and registers the routes the loader and the host own. Plugins are loaded at boot only.
import { createUnreviewedGate } from '../child/gate.mjs';
import { createChildRunner } from '../child/runner.mjs';
import { createSqliteDataBackend } from '../data/sqlite-backend.mjs';
import { createHostAreas } from '../host/index.mjs';
import { createWebhookRoutes } from '../host/webhook.routes.mjs';
import { createPublishableGate } from '../http/publishable.mjs';
import { createLoader } from '../loader/index.mjs';
import { createSettings } from '../settings/settings.mjs';
import { createKernelExtension } from './extension.mjs';

export function createKernelLoader(context, options = {}) {
  const {
    config,
    logger,
    store,
    audit,
    rbac,
    vault,
    registerRoutes,
    clock,
    stage,
    dormancy,
    allowRun,
    publicLimiter = null,
    bindScope = null,
    responseCache = null,
  } = context;
  const {
    network = {},
    backend = context.backend ?? createSqliteDataBackend({ store, clock }),
    scope = context.scope,
    hostOptions = context.hostOptions ?? {},
    extension = createKernelExtension,
    childConfig = {},
  } = options;
  const networkWithProxy = { outboundProxy: context.outboundProxy ?? null, ...network };
  const limits = { timeoutMs: config.pluginTimeoutMs, blockMs: config.pluginBlockLimitMs, ...(options.limits ?? {}) };
  const settings = createSettings({ audit, vault });
  /** @type {any} */
  let core = null;
  /** @type {any} */
  let api = null;
  const bridge = {
    manifestOf: (name) => core.manifestOf(name),
    isActive: (name) => core.get(name)?.state === 'active',
    list: () => core.list().map((plugin) => plugin.name),
    call: (plugin, handler, input) => core.callHandler(plugin, handler, input),
    // scopeValue undefined: every active claimant in list order. Otherwise claims with that exact scope_value come
    // first, then claims with no scope_value; a claim scoped to another value is dropped. Array sort is stable.
    claimants: (slot, scopeValue) => {
      const ranked = [];
      for (const plugin of core.list()) {
        if (plugin.state !== 'active') continue;
        const claims = (core.manifestOf(plugin.name)?.slots ?? []).filter((claim) => claim.slot === slot);
        if (claims.length === 0) continue;
        if (scopeValue === undefined || claims.some((claim) => claim.scope_value === scopeValue))
          ranked.push({ name: plugin.name, rank: 0 });
        else if (claims.some((claim) => claim.scope_value == null)) ranked.push({ name: plugin.name, rank: 1 });
      }
      return ranked.sort((a, b) => a.rank - b.rank).map((item) => item.name);
    },
  };
  const host = createHostAreas({
    store,
    audit,
    vault,
    settings,
    backend,
    loader: bridge,
    log: logger,
    clock,
    network: networkWithProxy,
    scope,
    allowRun: hostOptions.allowRun ?? allowRun ?? (() => true),
    // SQLite keeps sync fan-out (outbox: null) so earlier host tests stay unchanged; commerce cutover arms it.
    outbox: hostOptions.outboxArmed === true ? (hostOptions.outbox ?? null) : null,
    tickLock: hostOptions.tickLock ?? null,
    onRun: hostOptions.onRun ?? null,
    areas: hostOptions.areas ?? {},
  });
  const parts = { limits, host, audit, log: logger, getLoader: () => api, config, store, stage };
  const ext = extension === null ? {} : extension(parts);

  const publishableGate = createPublishableGate({ store, limiter: publicLimiter, bindScope });
  const unreviewedGate = createUnreviewedGate({ store, settings });
  const childRunner = createChildRunner({
    invoke: (plugin, qualified, args) => host.invoke(plugin, qualified, args),
    limits,
    log: logger,
    config: childConfig,
    hooks: {
      onDenied: (pluginName, denial) => core.recordDenied(pluginName, denial),
      onRespawn: async (pluginName, phase) => {
        if (phase === 'before') {
          host.detach(pluginName);
          return;
        }
        host.attach(pluginName);
        const child = core.instances.children().find((item) => item.name === pluginName);
        await audit.recordNow({
          actor: { type: 'system' },
          action: 'plugin.child_respawn',
          target: `plugin:${pluginName}`,
          outcome: 'success',
          details: { name: pluginName, last_exit: child?.last_exit ?? null },
        });
      },
      onGiveUp: (pluginName, reason) => {
        void audit.recordNow({
          actor: { type: 'system' },
          action: 'plugin.child_gave_up',
          target: `plugin:${pluginName}`,
          outcome: 'failure',
          details: { name: pluginName, reason },
        });
        void api.deactivate(pluginName, {
          reason: 'breaker',
          message: `the child process failed repeatedly: ${reason}`,
        });
      },
    },
  });
  core = createLoader({
    store,
    audit,
    vault,
    settings,
    policies: rbac.policies,
    paths: config.paths,
    env: context.env ?? process.env,
    imageDir: context.imageDir ?? null,
    imagePins: context.imagePins ?? null,
    getStage: stage.current,
    dormancy,
    limits,
    guard: ext.guard,
    invoke: host.invoke,
    onDetached: (name) => host.detach(name),
    timerCount: ext.timerCount,
    publishableGate,
    responseCache,
    unreviewedGate,
    childRunner,
    log: logger,
    clock,
  });

  let started = false;
  api = Object.freeze({
    async start() {
      if (started) throw new Error('the plugin loader is already started');
      started = true;
      await ext.start?.();
      const summary = await core.loadAll();
      for (const plugin of summary.plugins) if (plugin.state === 'active') host.attach(plugin.name);
      registerRoutes([
        ...core.routes(),
        ...createWebhookRoutes(() => host),
        ...(ext.routes?.({ loader: api, host }) ?? []),
      ]);
      return { states: summary.plugins.map(({ name, state }) => ({ name, state })) };
    },
    async stop() {
      try {
        await core.close();
      } finally {
        childRunner.killAll();
        host.close();
        await ext.stop?.();
      }
    },
    states: () => {
      const breakers = new Map((ext.breakers?.() ?? []).map((item) => [item.plugin, item]));
      return core.list().map(({ name, state }) => ({ name, state, breaker: breakers.get(name) ?? null }));
    },
    restartRecommended: () => core.status().restartRecommended,
    async reactivate(name, opts) {
      ext.beforeReactivate?.(name);
      const result = await core.reactivate(name, opts);
      if (result.state === 'active') host.attach(name);
      return result;
    },
    async activate(name, opts) {
      ext.beforeReactivate?.(name);
      const result = await core.activate(name, opts);
      if (result.state === 'active') host.attach(name);
      return result;
    },
    deactivate: (name, opts) => core.deactivate(name, opts),
    async upgrade(name, opts) {
      const result = await core.upgrade(name, opts);
      if (result?.state === 'active') host.attach(name);
      return result;
    },
    children: () => core.instances.children(),
    appRoutes({ exclude = [] } = {}) {
      const blocked = new Set(exclude.map((name) => `/plugins/${name}/`));
      const all = [
        ...core.routes(),
        ...createWebhookRoutes(() => host),
        ...(ext.routes?.({ loader: api, host }) ?? []),
      ];
      if (blocked.size === 0) return all;
      return all.filter((route) => ![...blocked].some((prefix) => route.path.startsWith(prefix)));
    },
    core,
    host,
    backend,
    settings,
  });
  return api;
}
