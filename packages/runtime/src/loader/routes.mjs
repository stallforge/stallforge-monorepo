// Manifest routes become routes of the route layer under /plugins/<name>/ with the declared policy. The handler is called
// by exported name; credentials never reach the plugin.
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { normalizeRouteAnswer } from '#sdk/host-contract';
import { HttpError } from '../http/errors.mjs';
import { defineRoute } from '../http/route.mjs';

const LISTED = new Set(errorCodes.codes.map((item) => item.code));
const WITHHELD = new Set(['authorization', 'cookie']);

export const routeStagesFor = (manifest) =>
  manifest.type === 'database' ? ['setup', 'system', 'commerce'] : ['system', 'commerce'];

function toHttp(plugin, error) {
  const code = LISTED.has(error?.code) ? error.code : 'handler_failed';
  return new HttpError(code, `plugin ${plugin}: ${String(error?.message ?? 'the handler failed').slice(0, 300)}`, {
    details: error?.details ?? undefined,
  });
}

export function buildRoutes(manifest, call, stages = routeStagesFor(manifest)) {
  return (manifest.routes ?? []).map((route) =>
    defineRoute({
      method: route.method,
      path: `/plugins/${manifest.name}${route.path}`,
      stages,
      policy: { permission: route.policy },
      bodyMode: 'json',
      ...(route.idempotency !== undefined ? { idempotency: route.idempotency } : {}),
      // Plugin handlers see every query string the caller sent; the closed default would refuse them all.
      schema: {
        query: { type: 'object', additionalProperties: { type: 'string' }, properties: {} },
      },
      handler: async (ctx) => {
        const request = {
          method: ctx.method,
          path: route.path.replace(/:([A-Za-z0-9_]+)/g, (_, key) => encodeURIComponent(String(ctx.params[key] ?? ''))),
          params: { ...ctx.params },
          query: Object.fromEntries(
            Object.entries(ctx.query ?? {}).map(([key, value]) => [
              key,
              String(Array.isArray(value) ? value[0] : value),
            ]),
          ),
          headers: Object.fromEntries(Object.entries(ctx.headers ?? {}).filter(([key]) => !WITHHELD.has(key))),
          body: ctx.body ?? null,
        };
        let answer;
        try {
          answer = await call(manifest.name, route.handler, request);
        } catch (error) {
          throw toHttp(manifest.name, error);
        }
        try {
          return normalizeRouteAnswer(answer);
        } catch {
          throw new HttpError(
            'handler_failed',
            `plugin ${manifest.name}: the handler ${route.handler} returned an invalid route answer`,
          );
        }
      },
    }),
  );
}
