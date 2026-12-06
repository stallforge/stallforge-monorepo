// Staff routes for publishable and secret keys. Create and rotate show the full value once; lists never return it.
import { toHttpError } from '../rbac/errors.mjs';
import { newId, nowIso } from '../store/normalize.mjs';
import { newKey } from '../tenancy/store-resolve.mjs';
import { HttpError, isListedCode } from './errors.mjs';
import { normalizeOrigin } from './publishable.mjs';
import { defineRoute, STAGES } from './route.mjs';

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const SCOPE = text(64);
const ORIGIN = text(255);
const ROUTE_KEY = text(200);
const emptyBody = { type: 'object', additionalProperties: false, properties: {} };

function toHttp(error) {
  if (error instanceof HttpError) return error;
  const mapped = toHttpError(error);
  if (mapped instanceof HttpError) return mapped;
  if (isListedCode(error?.code) && error.code !== 'internal_error') {
    return new HttpError(error.code, String(error.message).slice(0, 300), { details: error.details ?? undefined });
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

const actorOf = (ctx) => ({ type: ctx.actor.type, id: ctx.actor.id });

function parseOrigins(list) {
  if (!Array.isArray(list)) throw new HttpError('bad_input', 'allowed_origins must be a list of exact origins.');
  if (list.length > 200) throw new HttpError('bad_input', 'allowed_origins accepts at most 200 entries.');
  const out = [];
  for (const entry of list) {
    const normalized = normalizeOrigin(entry);
    if (normalized === null) throw new HttpError('bad_input', 'each allowed origin must be an exact origin.');
    out.push(normalized);
  }
  return out;
}

function parseRoutes(list) {
  if (!Array.isArray(list)) throw new HttpError('bad_input', 'allowed_routes must be a list of route keys.');
  if (list.length > 200) throw new HttpError('bad_input', 'allowed_routes accepts at most 200 entries.');
  if (!list.every((item) => typeof item === 'string' && item.length >= 1 && item.length <= 200)) {
    throw new HttpError('bad_input', 'each allowed route must be 1 to 200 characters.');
  }
  return list;
}

function viewPublishable(row) {
  return {
    id: row.id,
    tenant_id: row.for_tenant,
    store_id: row.for_store,
    prefix: row.key_prefix,
    allowed_origins: JSON.parse(row.allowed_origins),
    allowed_routes: JSON.parse(row.allowed_routes),
    status: row.status,
    created_at: row.created_at,
    revoked_at: row.revoked_at,
  };
}

export function createKeyRoutes(get) {
  const read = { permission: 'keys:read' };
  const write = { permission: 'keys:write' };
  const common = { stages: STAGES };

  return [
    defineRoute({
      ...common,
      method: 'GET',
      path: '/api/keys/publishable',
      policy: read,
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: guarded(async (ctx) => {
        const { store } = get();
        const tenantId = ctx.query.tenant_id;
        const storeId = ctx.query.store_id;
        let rows;
        if (tenantId && storeId) {
          rows = await store.all(
            `SELECT id, for_tenant, for_store, key_prefix, allowed_origins, allowed_routes, status, created_at, revoked_at
               FROM publishable_keys WHERE for_tenant = ? AND for_store = ? ORDER BY created_at, id`,
            [tenantId, storeId],
          );
        } else if (tenantId) {
          rows = await store.all(
            `SELECT id, for_tenant, for_store, key_prefix, allowed_origins, allowed_routes, status, created_at, revoked_at
               FROM publishable_keys WHERE for_tenant = ? ORDER BY created_at, id`,
            [tenantId],
          );
        } else {
          rows = await store.all(
            `SELECT id, for_tenant, for_store, key_prefix, allowed_origins, allowed_routes, status, created_at, revoked_at
               FROM publishable_keys ORDER BY created_at, id`,
          );
        }
        return { body: { keys: rows.map(viewPublishable) } };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/keys/publishable',
      policy: write,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['tenant_id', 'store_id', 'allowed_origins'],
          properties: {
            tenant_id: SCOPE,
            store_id: SCOPE,
            allowed_origins: { type: 'array', maxItems: 200, items: ORIGIN },
            allowed_routes: { type: 'array', maxItems: 200, items: ROUTE_KEY },
          },
        },
      },
      handler: guarded(async (ctx) => {
        const { store } = get();
        const origins = parseOrigins(ctx.body.allowed_origins);
        const routes = parseRoutes(ctx.body.allowed_routes ?? []);
        const storeRow = await store.get(`SELECT id FROM stores WHERE id = ? AND tenant_id = ? AND status = 'active'`, [
          ctx.body.store_id,
          ctx.body.tenant_id,
        ]);
        if (storeRow === null) throw new HttpError('not_found', 'No such active store.');
        const { key, hash, prefix } = newKey();
        const id = newId();
        const createdAt = nowIso(new Date());
        await store.transaction(async (tx) => {
          await tx.run(
            `INSERT INTO publishable_keys
              (id, for_tenant, for_store, key_hash, key_prefix, allowed_origins, allowed_routes, status, created_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL)`,
            [
              id,
              ctx.body.tenant_id,
              ctx.body.store_id,
              hash,
              prefix,
              JSON.stringify(origins),
              JSON.stringify(routes),
              createdAt,
            ],
          );
        });
        return {
          status: 201,
          body: {
            id,
            key,
            prefix,
            tenant_id: ctx.body.tenant_id,
            store_id: ctx.body.store_id,
            allowed_origins: origins,
            allowed_routes: routes,
            status: 'active',
            created_at: createdAt,
          },
        };
      }),
    }),
    defineRoute({
      ...common,
      method: 'PATCH',
      path: '/api/keys/publishable/:id',
      policy: write,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            allowed_origins: { type: 'array', maxItems: 200, items: ORIGIN },
            allowed_routes: { type: 'array', maxItems: 200, items: ROUTE_KEY },
          },
        },
      },
      handler: guarded(async (ctx) => {
        const { store } = get();
        const row = await store.get(
          `SELECT id, for_tenant, for_store, key_prefix, allowed_origins, allowed_routes, status, created_at, revoked_at
             FROM publishable_keys WHERE id = ?`,
          [ctx.params.id],
        );
        if (row === null || row.status !== 'active') throw new HttpError('not_found', 'No such publishable key.');
        const origins =
          ctx.body.allowed_origins === undefined
            ? JSON.parse(row.allowed_origins)
            : parseOrigins(ctx.body.allowed_origins);
        const routes =
          ctx.body.allowed_routes === undefined ? JSON.parse(row.allowed_routes) : parseRoutes(ctx.body.allowed_routes);
        await store.run(`UPDATE publishable_keys SET allowed_origins = ?, allowed_routes = ? WHERE id = ?`, [
          JSON.stringify(origins),
          JSON.stringify(routes),
          ctx.params.id,
        ]);
        return {
          body: viewPublishable({
            ...row,
            allowed_origins: JSON.stringify(origins),
            allowed_routes: JSON.stringify(routes),
          }),
        };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/keys/publishable/:id/rotate',
      policy: write,
      idempotency: 'required',
      schema: { body: emptyBody },
      handler: guarded(async (ctx) => {
        const { store } = get();
        const row = await store.get(`SELECT id, for_tenant, for_store, status FROM publishable_keys WHERE id = ?`, [
          ctx.params.id,
        ]);
        if (row === null || row.status !== 'active') throw new HttpError('not_found', 'No such publishable key.');
        const { key, hash, prefix } = newKey();
        await store.run(`UPDATE publishable_keys SET key_hash = ?, key_prefix = ? WHERE id = ?`, [
          hash,
          prefix,
          ctx.params.id,
        ]);
        return {
          body: {
            id: row.id,
            key,
            prefix,
            tenant_id: row.for_tenant,
            store_id: row.for_store,
            status: 'active',
          },
        };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/keys/publishable/:id/revoke',
      policy: write,
      idempotency: 'required',
      schema: { body: emptyBody },
      handler: guarded(async (ctx) => {
        const { store } = get();
        const row = await store.get(`SELECT id, status, revoked_at FROM publishable_keys WHERE id = ?`, [
          ctx.params.id,
        ]);
        if (row === null) throw new HttpError('not_found', 'No such publishable key.');
        if (row.status === 'revoked' || row.revoked_at !== null) return { status: 204 };
        await store.run(`UPDATE publishable_keys SET status = 'revoked', revoked_at = ? WHERE id = ?`, [
          nowIso(new Date()),
          ctx.params.id,
        ]);
        return { status: 204 };
      }),
    }),
    defineRoute({
      ...common,
      method: 'GET',
      path: '/api/keys/secret',
      policy: read,
      handler: guarded(async () => {
        const { apiKeys, store } = get();
        const keys = await apiKeys.list(store);
        return { body: { keys } };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/keys/secret',
      policy: write,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'store_id'],
          properties: {
            name: text(200),
            tenant_id: SCOPE,
            store_id: SCOPE,
            role_ids: { type: 'array', maxItems: 50, items: text(64) },
          },
        },
      },
      handler: guarded(async (ctx) => {
        const { store, apiKeys, actors } = get();
        const actor = actorOf(ctx);
        const created = await store.transaction(async (tx) => {
          const key = await apiKeys.create(tx, {
            name: ctx.body.name,
            tenantId: ctx.body.tenant_id ?? null,
            storeId: ctx.body.store_id,
            actor,
            requestId: ctx.requestId,
          });
          for (const roleId of ctx.body.role_ids ?? []) {
            await actors.assign(tx, { actorId: key.id, roleId, actor, requestId: ctx.requestId });
          }
          return key;
        });
        return {
          status: 201,
          body: {
            id: created.id,
            token: created.token,
            prefix: created.prefix,
            name: ctx.body.name,
            tenant_id: ctx.body.tenant_id ?? null,
            store_id: ctx.body.store_id,
            expires_at: created.expiresAt,
          },
        };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/keys/secret/:id/rotate',
      policy: write,
      idempotency: 'required',
      schema: { body: emptyBody },
      handler: guarded(async (ctx) => {
        const { store, apiKeys } = get();
        const rotated = await store.transaction((tx) =>
          apiKeys.rotate(tx, { id: ctx.params.id, actor: actorOf(ctx), requestId: ctx.requestId }),
        );
        return { body: { id: rotated.id, token: rotated.token, prefix: rotated.prefix } };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/keys/secret/:id/revoke',
      policy: write,
      idempotency: 'required',
      schema: { body: emptyBody },
      handler: guarded(async (ctx) => {
        const { store, apiKeys } = get();
        await store.transaction((tx) =>
          apiKeys.revoke(tx, { id: ctx.params.id, actor: actorOf(ctx), requestId: ctx.requestId }),
        );
        return { status: 204 };
      }),
    }),
  ];
}

export const routes = createKeyRoutes(() => {
  throw new Error('the key routes are not bound to the kernel');
});
