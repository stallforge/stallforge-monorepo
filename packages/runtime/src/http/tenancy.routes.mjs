// Staff provisioning API for tenants and stores. Mode 1 answers 412 until more tenancy modes unlock.
import { assertTimeZone, TIME_ZONE_KEY } from '../tenancy/default-scope.mjs';
import { actorOf, guarded } from './admin-support.mjs';
import { HttpError } from './errors.mjs';
import { defineRoute, STAGES } from './route.mjs';

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const NAME = text(120);
const ZONE = text(64);

export function createTenancyRoutes(get) {
  const read = { permission: 'tenant:read' };
  const write = { permission: 'tenant:write' };
  const common = { stages: STAGES };

  return [
    defineRoute({
      ...common,
      method: 'GET',
      path: '/api/tenants',
      policy: read,
      handler: guarded(async () => {
        const { store, tenancy } = get();
        const tenants = await store.all(
          `SELECT id, name, status, default_marker, created_at FROM tenants ORDER BY created_at, id`,
        );
        const stores = await store.all(
          `SELECT id, tenant_id, name, status, default_marker, created_at FROM stores ORDER BY created_at, id`,
        );
        const byTenant = new Map();
        for (const row of stores) {
          const list = byTenant.get(row.tenant_id) ?? [];
          list.push({
            id: row.id,
            name: row.name,
            status: row.status,
            is_default: row.default_marker === 'default',
            created_at: row.created_at,
          });
          byTenant.set(row.tenant_id, list);
        }
        return {
          body: {
            mode: await tenancy.mode(),
            tenants: tenants.map((row) => ({
              id: row.id,
              name: row.name,
              status: row.status,
              is_default: row.default_marker === 'default',
              created_at: row.created_at,
              stores: byTenant.get(row.id) ?? [],
            })),
          },
        };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/tenants',
      policy: write,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name'],
          properties: {
            name: NAME,
            store_name: NAME,
            time_zone: ZONE,
          },
        },
      },
      handler: guarded(async (ctx) => {
        const { store, settings, tenancy } = get();
        if (ctx.body.time_zone !== undefined && ctx.body.store_name === undefined) {
          throw new HttpError('bad_input', 'time_zone needs store_name.');
        }
        const actor = actorOf(ctx);
        const created = await store.transaction(async (tx) => {
          const tenant = await tenancy.provisionTenant(tx, { name: ctx.body.name, actor });
          let storeId = null;
          if (ctx.body.store_name !== undefined) {
            const shop = await tenancy.provisionStore(tx, {
              tenantId: tenant.id,
              name: ctx.body.store_name,
              actor,
            });
            storeId = shop.id;
            if (ctx.body.time_zone !== undefined) {
              await settings.set(tx, {
                owner: 'core',
                key: TIME_ZONE_KEY,
                value: assertTimeZone(ctx.body.time_zone),
                scope: { tenantId: tenant.id, storeId },
                actor,
                requestId: ctx.requestId,
              });
            }
          }
          return { tenant_id: tenant.id, store_id: storeId };
        });
        return { status: 201, body: created };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/tenants/:tenant_id/stores',
      policy: write,
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['tenant_id'],
          properties: { tenant_id: text(64) },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name'],
          properties: {
            name: NAME,
            time_zone: ZONE,
          },
        },
      },
      handler: guarded(async (ctx) => {
        const { store, settings, tenancy } = get();
        const tenantId = ctx.params.tenant_id;
        const actor = actorOf(ctx);
        const created = await store.transaction(async (tx) => {
          const tenant = await tx.get(`SELECT id FROM tenants WHERE id = ? AND status = 'active'`, [tenantId]);
          if (tenant === null) throw new HttpError('not_found', 'No such active tenant.');
          const shop = await tenancy.provisionStore(tx, { tenantId, name: ctx.body.name, actor });
          if (ctx.body.time_zone !== undefined) {
            await settings.set(tx, {
              owner: 'core',
              key: TIME_ZONE_KEY,
              value: assertTimeZone(ctx.body.time_zone),
              scope: { tenantId, storeId: shop.id },
              actor,
              requestId: ctx.requestId,
            });
          }
          return { tenant_id: tenantId, store_id: shop.id };
        });
        return { status: 201, body: created };
      }),
    }),
  ];
}

export const routes = createTenancyRoutes(() => {
  throw new Error('the tenancy routes are not bound to the kernel');
});
