// Open registry and plugin notices for the admin banner and plugins page.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const readPolicy = { permission: 'system:read' };

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (isListedCode(error?.code) && error.code !== 'internal_error') {
    return new HttpError(error.code, String(error.message).slice(0, 300), {
      details: error.details ?? undefined,
    });
  }
  return error;
}

const guarded = (fn) => async (ctx) => {
  try {
    return await fn(ctx);
  } catch (error) {
    throw toHttp(error);
  }
};

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/registry/notices',
      stages: afterSetup,
      policy: readPolicy,
      handler: guarded(async () => {
        const notices = get().notices;
        if (!notices) throw new HttpError('precondition_failed', 'registry notices are not ready');
        return { body: { notices: await notices.active({ limit: 200 }) } };
      }),
    }),
  ];
}

export const routes = createRoutes(() => ({
  notices: {
    active: async () => [],
  },
}));
