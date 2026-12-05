// Activation and deactivation routes. Handlers map loader and swap failures onto the closed error list.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { SwapError } from '../http/swap.mjs';

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (error instanceof SwapError) {
    return new HttpError(error.apiCode, String(error.message).slice(0, 300), {
      details: error.details ?? undefined,
    });
  }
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

export function createActivationRoutes(get) {
  const install = { permission: 'plugin:install' };
  return [
    defineRoute({
      method: 'POST',
      path: '/api/plugins/:name/activate',
      stages: STAGES,
      policy: install,
      idempotency: 'none',
      gateExempt: true,
      handler: guarded(async (ctx) => ({
        body: await get().activation.activate(ctx.params.name, { actor: actorOf(ctx) }),
      })),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/plugins/:name/deactivate',
      stages: STAGES,
      policy: install,
      idempotency: 'none',
      gateExempt: true,
      handler: guarded(async (ctx) => ({
        body: await get().activation.deactivate(ctx.params.name, { actor: actorOf(ctx) }),
      })),
    }),
  ];
}

export const routes = createActivationRoutes(() => {
  throw new Error('the activation routes are not bound to the kernel');
});
