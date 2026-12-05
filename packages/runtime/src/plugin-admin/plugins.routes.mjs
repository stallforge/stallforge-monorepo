// Plugin management and the feature registry. Every route declares its policy; approval, the capability list and reactivation
// need the explicit plugin:install permission. The routes are built from a getter so the kernel binds them to its services.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const approveBody = {
  type: 'object',
  additionalProperties: false,
  required: ['capabilities'],
  properties: {
    capabilities: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 80 } },
    network_domains: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 253 } },
  },
};

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (isListedCode(error?.code) && error.code !== 'internal_error')
    return new HttpError(error.code, String(error.message).slice(0, 300), { details: error.details ?? undefined });
  return error;
}
const actorOf = (ctx) => ({ type: ctx.actor.type, id: ctx.actor.id });
const guarded = (fn) => async (ctx) => {
  try {
    return await fn(ctx);
  } catch (error) {
    throw toHttp(error);
  }
};

export function createPluginRoutes(get) {
  const install = { permission: 'plugin:install' };
  return [
    defineRoute({
      method: 'GET',
      path: '/api/plugins',
      stages: STAGES,
      policy: { permission: 'system:read' },
      handler: guarded(async () => ({ body: await get().admin.list() })),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/plugins/:name/approval',
      stages: STAGES,
      policy: install,
      handler: guarded(async (ctx) => ({ body: await get().admin.describe(ctx.params.name) })),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/plugins/:name/approve',
      stages: STAGES,
      policy: install,
      idempotency: 'none',
      schema: { body: approveBody },
      handler: guarded(async (ctx) => ({
        body: await get().admin.approve(ctx.params.name, ctx.body, actorOf(ctx), ctx.requestId),
      })),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/plugins/:name/reactivate',
      stages: STAGES,
      policy: install,
      idempotency: 'none',
      handler: guarded(async (ctx) => ({ body: await get().admin.reactivate(ctx.params.name, actorOf(ctx)) })),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/features',
      stages: STAGES.filter((stage) => stage !== 'setup'),
      policy: { authenticated: true },
      handler: guarded(async () => ({ body: get().features.list() })),
    }),
  ];
}

export const routes = createPluginRoutes(() => {
  throw new Error('the plugin routes are not bound to the kernel');
});
