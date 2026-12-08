// Installed plugin management: upgrade, detach, attach, remove-data, installed list.
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { DownloadError } from '../registry/download.mjs';
import { InstallError } from '../registry/install.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const installPolicy = { permission: 'plugin:install' };
const readPolicy = { permission: 'system:read' };

const nameBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80 },
    confirm: {
      type: 'object',
      additionalProperties: false,
      properties: {
        unreviewed: { type: 'boolean' },
      },
    },
  },
};

const upgradeBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'version', 'registry_id', 'confirm'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80 },
    version: { type: 'string', minLength: 1, maxLength: 40 },
    registry_id: { type: 'string', minLength: 1, maxLength: 200 },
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

const removeDataBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'confirm_name'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80 },
    confirm_name: { type: 'string', minLength: 1, maxLength: 80 },
  },
};

const upgradeParams = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80 },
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
      path: '/api/registry/installed',
      stages: afterSetup,
      policy: readPolicy,
      handler: guarded(async () => {
        const installed = get().installed;
        if (!installed) throw new HttpError('precondition_failed', 'installed list is not ready');
        return { body: await installed.list() };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/registry/upgrade/:name',
      stages: afterSetup,
      policy: installPolicy,
      schema: { params: upgradeParams },
      handler: guarded(async (ctx) => {
        const upgrade = get().upgrade;
        if (!upgrade) throw new HttpError('precondition_failed', 'the upgrade service is not ready');
        const body = await upgrade.reviewUpgrade(ctx.params.name);
        return { body };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registry/upgrade',
      stages: afterSetup,
      policy: installPolicy,
      idempotency: 'none',
      gateExempt: true,
      maxBodyBytes: 65_536,
      schema: { body: upgradeBody },
      handler: guarded(async (ctx) => {
        const upgrade = get().upgrade;
        if (!upgrade) throw new HttpError('precondition_failed', 'the upgrade service is not ready');
        const body = await upgrade.upgrade({
          name: ctx.body.name,
          version: ctx.body.version,
          registry_id: ctx.body.registry_id,
          confirm: ctx.body.confirm,
          actor: actorOf(ctx),
          requestId: ctx.requestId,
        });
        return { body };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registry/detach',
      stages: afterSetup,
      policy: installPolicy,
      idempotency: 'none',
      gateExempt: true,
      maxBodyBytes: 65_536,
      schema: { body: nameBody },
      handler: guarded(async (ctx) => {
        const detach = get().detach;
        if (!detach) throw new HttpError('precondition_failed', 'the detach service is not ready');
        const body = await detach.detach({
          name: ctx.body.name,
          actor: actorOf(ctx),
          requestId: ctx.requestId,
        });
        return { body };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registry/attach',
      stages: afterSetup,
      policy: installPolicy,
      idempotency: 'none',
      gateExempt: true,
      maxBodyBytes: 65_536,
      schema: { body: nameBody },
      handler: guarded(async (ctx) => {
        const detach = get().detach;
        if (!detach) throw new HttpError('precondition_failed', 'the detach service is not ready');
        const body = await detach.attach({
          name: ctx.body.name,
          confirm: ctx.body.confirm,
          actor: actorOf(ctx),
          requestId: ctx.requestId,
        });
        return { body };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registry/remove-data',
      stages: afterSetup,
      policy: installPolicy,
      idempotency: 'none',
      gateExempt: true,
      maxBodyBytes: 65_536,
      schema: { body: removeDataBody },
      handler: guarded(async (ctx) => {
        const removeData = get().removeData;
        if (!removeData) throw new HttpError('precondition_failed', 'the remove-data service is not ready');
        const body = await removeData.removeData({
          name: ctx.body.name,
          confirm_name: ctx.body.confirm_name,
          actor: actorOf(ctx),
          requestId: ctx.requestId,
        });
        return { body };
      }),
    }),
  ];
}

export const routes = createRoutes(() => ({
  upgrade: { reviewUpgrade: async () => ({}), upgrade: async () => ({}) },
  detach: { detach: async () => ({}), attach: async () => ({}) },
  removeData: { removeData: async () => ({}) },
  installed: { list: async () => ({ plugins: [], restart: { recommended: false, reasons: [] } }) },
}));
