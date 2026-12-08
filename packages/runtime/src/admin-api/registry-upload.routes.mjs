// Admin upload check and install for offline plugin bundles.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { InstallError } from '../registry/install.mjs';
import { MAX_BASE64_CHARS } from '../registry/upload.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const policy = { permission: 'plugin:install' };

const fileBody = {
  type: 'object',
  additionalProperties: false,
  required: ['file_base64'],
  properties: {
    file_base64: { type: 'string', minLength: 1, maxLength: MAX_BASE64_CHARS },
  },
};

const installBody = {
  type: 'object',
  additionalProperties: false,
  required: ['file_base64', 'confirm'],
  properties: {
    file_base64: { type: 'string', minLength: 1, maxLength: MAX_BASE64_CHARS },
    confirm: {
      type: 'object',
      additionalProperties: false,
      required: ['capabilities', 'network_domains', 'unreviewed'],
      properties: {
        capabilities: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 80 } },
        network_domains: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 253 } },
        unreviewed: { type: 'boolean' },
      },
    },
  },
};

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (error instanceof InstallError) {
    return new HttpError(error.code, error.message, { details: error.details ?? undefined });
  }
  if (isListedCode(error?.code) && error.code !== 'internal_error') {
    return new HttpError(error.code, String(error.message).slice(0, 300), {
      details: error.details ?? undefined,
    });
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

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'POST',
      path: '/api/registry/upload/check',
      stages: afterSetup,
      policy,
      idempotency: 'none',
      maxBodyBytes: 12 * 1024 * 1024,
      schema: { body: fileBody },
      handler: guarded(async (ctx) => {
        const upload = get().upload;
        if (!upload) throw new HttpError('precondition_failed', 'the upload service is not ready');
        return { body: await upload.check(ctx.body, actorOf(ctx), ctx.requestId) };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registry/upload/install',
      stages: afterSetup,
      policy,
      idempotency: 'none',
      gateExempt: true,
      maxBodyBytes: 12 * 1024 * 1024,
      schema: { body: installBody },
      handler: guarded(async (ctx) => {
        const upload = get().upload;
        if (!upload) throw new HttpError('precondition_failed', 'the upload service is not ready');
        return { body: await upload.install(ctx.body, actorOf(ctx), ctx.requestId) };
      }),
    }),
  ];
}

export const routes = createRoutes(() => ({
  upload: {
    check: async () => ({}),
    install: async () => ({}),
  },
}));
