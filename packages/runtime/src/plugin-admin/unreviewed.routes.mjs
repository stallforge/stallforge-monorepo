// Status and switch for unreviewed plugins. Reading needs system:read; changing needs the install permission.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const body = {
  type: 'object',
  additionalProperties: false,
  required: ['enabled'],
  properties: { enabled: { type: 'boolean' }, confirm: { type: 'boolean' } },
};
const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const toHttp = (error) =>
  error instanceof HttpError
    ? error
    : isListedCode(error?.code) && error.code !== 'internal_error'
      ? new HttpError(error.code, String(error.message).slice(0, 300), { details: error.details ?? undefined })
      : error;
const guarded = (fn) => async (ctx) => {
  try {
    return await fn(ctx);
  } catch (error) {
    throw toHttp(error);
  }
};

export function createUnreviewedRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/plugins/unreviewed-setting',
      stages: afterSetup,
      policy: { permission: 'system:read' },
      handler: guarded(async () => ({ body: await get().status() })),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/plugins/unreviewed-setting',
      stages: afterSetup,
      policy: { permission: 'plugin:install' },
      // The write sets one value, so repeating it changes nothing; the existing plugin routes also use none.
      idempotency: 'none',
      schema: { body },
      handler: guarded(async (ctx) => ({
        body: await get().set(ctx.body, { type: ctx.actor.type, id: ctx.actor.id }, ctx.requestId),
      })),
    }),
  ];
}

export const routes = createUnreviewedRoutes(() => {
  throw new Error('the unreviewed-plugin routes are not bound to the kernel');
});
