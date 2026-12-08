// Credential-less probe: API version, origin allow check, and whether first-run setup is done.
import { brand } from '#contracts/brand';
import { normalizeOrigin } from '../http/publishable.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { hasActiveSuperuser } from '../setup/stage.mjs';

const API_VERSION = '0';
const SUPPORTED = Object.freeze([API_VERSION]);

function originAllowed(origin, allowed) {
  const want = normalizeOrigin(origin);
  if (want === null) return false;
  if (!Array.isArray(allowed) || allowed.length === 0) return false;
  return allowed.some((entry) => normalizeOrigin(entry) === want);
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/probe',
      stages: STAGES,
      policy: {
        public: true,
        reason: 'health: reports the API version and origin check, no data',
      },
      handler: async (ctx) => {
        const { store, config } = get();
        const setupComplete = await hasActiveSuperuser(store);
        return {
          headers: {
            'access-control-allow-origin': '*',
            'cache-control': 'no-store',
          },
          body: {
            product: brand.slug,
            api_version: API_VERSION,
            supported_versions: [...SUPPORTED],
            origin_allowed: originAllowed(ctx.headers.origin, config?.adminOrigins),
            setup_complete: setupComplete,
          },
        };
      },
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin probe routes are not bound to the kernel');
});
