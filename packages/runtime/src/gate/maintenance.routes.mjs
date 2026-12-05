// Maintenance mode routes. The toggle itself is gate-exempt so an operator can turn the mode off while it is on.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (isListedCode(error?.code) && error.code !== 'internal_error') {
    return new HttpError(error.code, String(error.message).slice(0, 300), { details: error.details ?? undefined });
  }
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

const bodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['enabled'],
  properties: { enabled: { type: 'boolean' } },
};

export function createMaintenanceRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/system/maintenance',
      stages: STAGES.filter((stage) => stage !== 'setup'),
      policy: { permission: 'system:read' },
      handler: guarded(async () => ({ body: get().maintenance.status() })),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/system/maintenance',
      stages: STAGES.filter((stage) => stage !== 'setup'),
      policy: { permission: 'system:maintenance' },
      idempotency: 'none',
      gateExempt: true,
      schema: { body: bodySchema },
      handler: guarded(async (ctx) => ({
        body: await get().maintenance.set(ctx.body.enabled, {
          actor: actorOf(ctx),
          requestId: ctx.requestId,
        }),
      })),
    }),
  ];
}

export const routes = createMaintenanceRoutes(() => {
  throw new Error('the maintenance routes are not bound to the kernel');
});
