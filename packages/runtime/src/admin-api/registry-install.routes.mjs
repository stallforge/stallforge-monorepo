// Install and review routes for plugins from a verified registry.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { DownloadError } from '../registry/download.mjs';
import { InstallError } from '../registry/install.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const installPolicy = { permission: 'plugin:install' };

const reviewParams = {
  type: 'object',
  additionalProperties: false,
  required: ['registry_id', 'name', 'version'],
  properties: {
    registry_id: { type: 'string', minLength: 1, maxLength: 200 },
    name: { type: 'string', minLength: 1, maxLength: 80 },
    version: { type: 'string', minLength: 1, maxLength: 40 },
  },
};

const installBody = {
  type: 'object',
  additionalProperties: false,
  required: ['registry_id', 'name', 'version', 'confirm'],
  properties: {
    registry_id: { type: 'string', minLength: 1, maxLength: 200 },
    name: { type: 'string', minLength: 1, maxLength: 80 },
    version: { type: 'string', minLength: 1, maxLength: 40 },
    confirm: {
      type: 'object',
      additionalProperties: false,
      required: ['capabilities', 'network_domains'],
      properties: {
        capabilities: { type: 'array', items: { type: 'string' }, maxItems: 64 },
        network_domains: { type: 'array', items: { type: 'string' }, maxItems: 64 },
        dependencies: {
          type: 'array',
          maxItems: 20,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'version', 'capabilities', 'network_domains'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              version: { type: 'string', minLength: 1, maxLength: 40 },
              capabilities: { type: 'array', items: { type: 'string' }, maxItems: 64 },
              network_domains: { type: 'array', items: { type: 'string' }, maxItems: 64 },
            },
          },
        },
        unreviewed: { type: 'boolean' },
      },
    },
  },
};

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (error instanceof InstallError || error instanceof DownloadError) {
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
      method: 'GET',
      path: '/api/registry/review/:registry_id/:name/:version',
      stages: afterSetup,
      policy: installPolicy,
      schema: { params: reviewParams },
      handler: guarded(async (ctx) => {
        const installer = get().installer;
        if (!installer) throw new HttpError('precondition_failed', 'the installer is not ready');
        const body = await installer.review({
          registry_id: ctx.params.registry_id,
          name: ctx.params.name,
          version: ctx.params.version,
        });
        return { body };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registry/install',
      stages: afterSetup,
      policy: installPolicy,
      idempotency: 'none',
      gateExempt: true,
      maxBodyBytes: 65_536,
      schema: { body: installBody },
      handler: guarded(async (ctx) => {
        const installer = get().installer;
        if (!installer) throw new HttpError('precondition_failed', 'the installer is not ready');
        const body = await installer.install({
          target: {
            registry_id: ctx.body.registry_id,
            name: ctx.body.name,
            version: ctx.body.version,
          },
          confirm: ctx.body.confirm,
          actor: actorOf(ctx),
          requestId: ctx.requestId,
        });
        return { body };
      }),
    }),
  ];
}

export const routes = createRoutes(() => ({
  installer: {
    review: async () => ({}),
    install: async () => ({}),
  },
}));
