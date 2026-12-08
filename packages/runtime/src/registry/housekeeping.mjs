// Background registry refresh: at most once per six hours of the injected clock; never throws into the loop.

const WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * @param {{
 *   registry: { refreshAll: Function, list: Function },
 *   sweeps?: Array<{ name: string, run: () => Promise<any> }>,
 *   clock?: () => Date,
 *   logger?: { warn?: Function },
 * }} options
 */
export function createRegistryHousekeeping({ registry, sweeps = [], clock = () => new Date(), logger = null }) {
  /** @type {number | null} */
  let lastRefreshAt = null;

  async function registryRefresh() {
    try {
      const now = clock().getTime();
      if (lastRefreshAt !== null && now - lastRefreshAt < WINDOW_MS) return { skipped: true };
      const listed = await registry.list();
      const enabled = listed.registries.filter((item) => item.enabled);
      if (enabled.length === 0) {
        lastRefreshAt = now;
        return { skipped: true, reason: 'none_enabled' };
      }
      lastRefreshAt = now;
      const result = await registry.refreshAll();
      const sweepResults = [];
      for (const step of sweeps) {
        try {
          sweepResults.push({ name: step.name, result: await step.run() });
        } catch (error) {
          logger?.warn?.('registry_sweep_failed', { name: step.name, error });
          sweepResults.push({ name: step.name, error: String(error?.message ?? error) });
        }
      }
      return { refreshed: true, result, sweeps: sweepResults };
    } catch (error) {
      logger?.warn?.('registry_refresh_failed', { error });
      return { refreshed: false, error: String(error?.message ?? error) };
    }
  }

  return { registryRefresh };
}
