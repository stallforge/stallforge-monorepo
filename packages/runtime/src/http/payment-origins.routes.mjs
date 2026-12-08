// Publishable route that answers the payment origins active plugins declared for storefront CSP.
import { HttpError } from './errors.mjs';
import { collectPaymentOrigins, DIRECTIVES } from './payment-origins.mjs';
import { FORBIDDEN_MESSAGE } from './publishable.mjs';
import { defineRoute, STAGES } from './route.mjs';

const ROUTE_KEY = 'core:payment-origins';
const COMMERCE = STAGES.filter((stage) => stage !== 'setup');

function view(value) {
  const list = (items) => (Array.isArray(items) ? items.filter((item) => typeof item === 'string') : []);
  const pick = (source) => Object.fromEntries(DIRECTIVES.map((name) => [name, list(source?.[name])]));
  return {
    items: (Array.isArray(value?.items) ? value.items : []).map((item) => ({
      plugin: String(item.plugin),
      ...pick(item),
    })),
    combined: pick(value?.combined),
  };
}

/**
 * @param {() => {
 *   gate?: { prepare?: Function, preflight?: Function } | null,
 *   activeManifests?: () => Array<{ name: string, manifest: unknown }>,
 * }} get
 */
export function createPaymentOriginRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/store/payment-origins',
      stages: COMMERCE,
      policy: { publishable: true },
      publicFields: view,
      prepare: (req) => {
        const gate = get().gate;
        if (gate === null || gate === undefined || typeof gate.prepare !== 'function') {
          throw new HttpError('forbidden', FORBIDDEN_MESSAGE);
        }
        return gate.prepare(req, { routeKey: ROUTE_KEY });
      },
      handler: async () => {
        const list = typeof get().activeManifests === 'function' ? get().activeManifests() : [];
        return {
          headers: { 'cache-control': 'public, max-age=30' },
          body: collectPaymentOrigins(list),
        };
      },
    }),
    defineRoute({
      method: 'OPTIONS',
      path: '/store/payment-origins',
      stages: COMMERCE,
      policy: { publishable: true },
      publicFields: (value) => value,
      idempotency: 'none',
      handler: async (ctx) => {
        const gate = get().gate;
        if (gate === null || gate === undefined || typeof gate.preflight !== 'function') {
          throw new HttpError('forbidden', FORBIDDEN_MESSAGE);
        }
        const admitted = await gate.preflight({
          headers: ctx.headers,
          routeKey: ROUTE_KEY,
          allowMethods: ['GET'],
          credentials: false,
        });
        return Object.freeze({
          status: 204,
          headers: Object.freeze({ ...admitted.headers, 'access-control-allow-methods': 'GET' }),
        });
      },
    }),
  ];
}

export const routes = createPaymentOriginRoutes(() => {
  throw new Error('the payment origin routes are not bound to the kernel');
});
