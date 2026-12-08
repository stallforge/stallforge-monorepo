// Background registry refresh: at most once per six hours of the injected clock; sweeps run every call.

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

  async function runSweeps() {
    const sweepResults = [];
    for (const step of sweeps) {
      try {
        sweepResults.push({ name: step.name, result: await step.run() });
      } catch (error) {
        logger?.warn?.('registry_sweep_failed', { name: step.name, error });
        sweepResults.push({ name: step.name, error: String(error?.message ?? error) });
      }
    }
    return sweepResults;
  }

  async function registryRefresh() {
    try {
      const now = clock().getTime();
      let refreshed = false;
      /** @type {any} */
      let result = { skipped: true };

      if (lastRefreshAt === null || now - lastRefreshAt >= WINDOW_MS) {
        const listed = await registry.list();
        const enabled = listed.registries.filter((item) => item.enabled);
        lastRefreshAt = now;
        if (enabled.length === 0) {
          result = { skipped: true, reason: 'none_enabled' };
        } else {
          result = await registry.refreshAll();
          refreshed = true;
        }
      }

      const sweepResults = await runSweeps();
      return refreshed
        ? { refreshed: true, result, sweeps: sweepResults }
        : { refreshed: false, skipped: true, result, sweeps: sweepResults };
    } catch (error) {
      logger?.warn?.('registry_refresh_failed', { error });
      return { refreshed: false, error: String(error?.message ?? error) };
    }
  }

  return { registryRefresh };
}
