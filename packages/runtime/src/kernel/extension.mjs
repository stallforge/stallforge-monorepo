// What the loader adapter needs for containment: the guard, timer leak detection, the wiring from an opened breaker to
// deactivation (awaited dispose, registry state, audit) and breaker states for readiness. The plugin management routes are
// added to this extension by edit E6 (after the drafted code).
import { createFeatureRegistry } from '../features/index.mjs';
import { createKernelGuard } from '../guard/index.mjs';
import { createTimerWatch } from '../guard/timer-watch.mjs';
import { createPluginAdmin } from '../plugin-admin/admin.mjs';
import { createPluginRoutes } from '../plugin-admin/plugins.routes.mjs';
import { createUnreviewedAdmin } from '../plugin-admin/unreviewed.mjs';
import { createUnreviewedRoutes } from '../plugin-admin/unreviewed.routes.mjs';

export function createKernelExtension({ limits, audit, log, getLoader, store, stage }) {
  const timers = createTimerWatch();
  const pending = new Set();

  async function onBreaker(plugin, reason) {
    if (pending.has(plugin)) return;
    pending.add(plugin);
    try {
      await getLoader().deactivate(plugin, { reason: 'breaker', message: `circuit breaker opened: ${reason}` });
      await audit.recordNow({
        actor: { type: 'system' },
        action: 'plugin.breaker_open',
        target: `plugin:${plugin}`,
        outcome: 'failure',
        details: { plugin, reason },
      });
    } catch (error) {
      log.error('breaker_deactivation_failed', { plugin, error });
    } finally {
      pending.delete(plugin);
    }
  }
  const guard = createKernelGuard({
    limits,
    timers: /** @type {any} */ (timers),
    log,
    onOpen: onBreaker,
    exempt: (name) => {
      try {
        const loader = getLoader();
        const manifest = loader?.manifestOf?.(name) ?? loader?.core?.manifestOf?.(name) ?? null;
        if (manifest === null) return false;
        if (manifest.type === 'database') return true;
        return (manifest.slots ?? []).some((claim) => claim.slot === 'database');
      } catch {
        return false;
      }
    },
  });
  /** @type {{ admin: ReturnType<typeof createPluginAdmin>, features: ReturnType<typeof createFeatureRegistry>, unreviewed: ReturnType<typeof createUnreviewedAdmin> } | null} */
  let services = null;

  return {
    guard,
    timerCount: (name) => timers.take(name),
    async start() {
      timers.install();
      guard.start();
    },
    async stop() {
      guard.close();
      timers.uninstall();
    },
    breakers: () => guard.states(),
    beforeReactivate: (name) => guard.reset(name),
    routes: ({ loader }) => {
      services ??= {
        admin: createPluginAdmin({ loader, guard, store, audit, stage }),
        features: createFeatureRegistry({ loader }),
        unreviewed: createUnreviewedAdmin({
          loader,
          gate: loader.core.unreviewedGate,
          store,
          audit,
        }),
      };
      return [...createPluginRoutes(() => services), ...createUnreviewedRoutes(() => services.unreviewed)];
    },
  };
}
