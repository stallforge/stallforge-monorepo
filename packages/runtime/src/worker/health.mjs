// Minimal health surface for the worker: live and ready only.
import { createRouteLayer } from '../http/layer.mjs';
import { defineRoute } from '../http/route.mjs';
import { startServer } from '../http/server.mjs';

/**
 * @param {{
 *   kernel: any,
 *   host: string,
 *   port: number,
 *   logger: any,
 * }} options
 */
export async function createWorkerHealth({ kernel, host, port, logger }) {
  const layer = createRouteLayer({
    getStage: () => 'commerce',
    authorize: async () => false,
    authenticate: async () => null,
    logger,
  });
  layer.register(
    defineRoute({
      method: 'GET',
      path: '/health/live',
      stages: ['commerce'],
      policy: { public: true, reason: 'health: worker liveness' },
      handler: async () => ({ body: { status: 'live' } }),
    }),
    defineRoute({
      method: 'GET',
      path: '/health/ready',
      stages: ['commerce'],
      policy: { public: true, reason: 'health: worker readiness' },
      handler: async () => {
        try {
          await kernel.store.get('SELECT 1 AS ok', []);
          const status = kernel.background.status?.() ?? {};
          const age = status.lastTickAt ? Date.now() - status.lastTickAt : null;
          const interval = kernel.config.backgroundMs ?? 1000;
          const stale =
            age === null
              ? status.running === true && Date.now() - (status.startedAt ?? Date.now()) > interval
              : age > 5 * interval;
          if (!status.running || stale || status.lastError) {
            return {
              status: 503,
              body: {
                status: 'not_ready',
                plugins: kernel.loader?.states?.()?.length ?? 0,
                last_tick_age_ms: age,
              },
            };
          }
          return {
            body: {
              status: 'ready',
              plugins: kernel.loader?.states?.()?.length ?? 0,
              last_tick_age_ms: age,
            },
          };
        } catch {
          return { status: 503, body: { status: 'not_ready' } };
        }
      },
    }),
  );
  const bound = await startServer({ layer, host, port, logger });
  return {
    port: bound.port,
    close: () =>
      new Promise((resolve) => {
        bound.server.close(() => resolve(undefined));
      }),
  };
}
