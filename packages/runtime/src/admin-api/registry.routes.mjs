// Admin routes for plugin registries and the directory. Mutating calls need plugin:install.
// Service refusals surface as closed-list codes with details.reason (for example fingerprint_mismatch).
import { HttpError, isListedCode } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { RegistryError } from '../registry/service.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const install = { permission: 'plugin:install' };
const read = { permission: 'system:read' };

const idParams = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 200 } },
};

const fingerprintBody = {
  type: 'object',
  additionalProperties: false,
  required: ['url', 'root_public_key', 'root_key_id'],
  properties: {
    url: { type: 'string', minLength: 8, maxLength: 300 },
    root_public_key: { type: 'string', minLength: 1, maxLength: 200 },
    root_key_id: { type: 'string', minLength: 1, maxLength: 80 },
  },
};

const addBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'url', 'root_public_key', 'root_key_id', 'confirm_fingerprint'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 60 },
    url: { type: 'string', minLength: 8, maxLength: 300 },
    root_public_key: { type: 'string', minLength: 1, maxLength: 200 },
    root_key_id: { type: 'string', minLength: 1, maxLength: 80 },
    confirm_fingerprint: { type: 'string', minLength: 1, maxLength: 200 },
  },
};

const patchBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    url: { type: 'string', minLength: 8, maxLength: 300 },
    name: { type: 'string', minLength: 1, maxLength: 60 },
  },
};

const directoryQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    search: { type: 'string', maxLength: 100 },
    type: { type: 'string', maxLength: 40 },
    limit: { type: 'integer', minimum: 1, maximum: 200 },
  },
};

function toHttp(error) {
  if (error instanceof HttpError) return error;
  if (error instanceof RegistryError) {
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
      path: '/api/registries',
      stages: afterSetup,
      policy: read,
      handler: guarded(async () => ({ body: await get().registry.list() })),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registries/fingerprint',
      stages: afterSetup,
      policy: install,
      idempotency: 'none',
      schema: { body: fingerprintBody },
      handler: guarded(async (ctx) => ({ body: await get().registry.preview(ctx.body) })),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registries',
      stages: afterSetup,
      policy: install,
      idempotency: 'none',
      schema: { body: addBody },
      handler: guarded(async (ctx) => ({
        status: 201,
        body: await get().registry.add(ctx.body, { actor: actorOf(ctx) }),
      })),
    }),
    defineRoute({
      method: 'PATCH',
      path: '/api/registries/:id',
      stages: afterSetup,
      policy: install,
      idempotency: 'none',
      schema: { params: idParams, body: patchBody },
      handler: guarded(async (ctx) => ({
        body: await get().registry.update(ctx.params.id, ctx.body, { actor: actorOf(ctx) }),
      })),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/registries/:id',
      stages: afterSetup,
      policy: install,
      idempotency: 'none',
      schema: { params: idParams },
      handler: guarded(async (ctx) => ({
        body: await get().registry.remove(ctx.params.id, { actor: actorOf(ctx) }),
      })),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/registries/:id/refresh',
      stages: afterSetup,
      policy: install,
      idempotency: 'none',
      schema: { params: idParams },
      handler: guarded(async (ctx) => ({
        body: await get().registry.refresh(ctx.params.id, { actor: actorOf(ctx) }),
      })),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/registry/directory',
      stages: afterSetup,
      policy: read,
      schema: { query: directoryQuery },
      coerceQuery: true,
      handler: guarded(async (ctx) => ({ body: await get().registry.directory(ctx.query ?? {}) })),
    }),
  ];
}

export const routes = createRoutes(() => ({
  registry: {
    list: async () => ({ registries: [] }),
    preview: async () => ({ ok: false }),
    add: async () => ({}),
    update: async () => ({}),
    remove: async () => ({ ok: true }),
    refresh: async () => ({}),
    directory: async () => ({ entries: [], registries: [] }),
  },
}));
