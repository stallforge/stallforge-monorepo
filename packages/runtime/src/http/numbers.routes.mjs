// Staff API to define and list number series for a store (or the default store).
import { TENANT_WIDE_STORE } from '../tenancy/scope.mjs';
import { actorOf, guarded, resolveScope } from './admin-support.mjs';
import { defineRoute, STAGES } from './route.mjs';

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const SCOPE = text(64);

function scopeFrom(ids) {
  return {
    ...(ids.tenant_id !== undefined ? { tenant_id: ids.tenant_id } : {}),
    ...(ids.store_id !== undefined ? { store_id: ids.store_id } : {}),
  };
}

export function createNumbersRoutes(get) {
  const read = { permission: 'series:read' };
  const write = { permission: 'series:write' };
  const common = { stages: STAGES };

  return [
    defineRoute({
      ...common,
      method: 'GET',
      path: '/api/numbers/series',
      policy: read,
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      scope: ({ query }) => scopeFrom(query),
      handler: guarded(async (ctx) => {
        const { store, numbers } = get();
        const scope = await resolveScope(store, ctx.query);
        const sc = { tenant: scope.tenantId, store: scope.storeId };
        const rows = await numbers.transaction(sc, (tx) =>
          tx.all(
            `SELECT name, prefix, include_year, pad_width, start_value, next_value, scope_level
               FROM number_series
              WHERE tenant_id = ? AND store_id IN (?, ?)
              ORDER BY name`,
            [sc.tenant, sc.store, TENANT_WIDE_STORE],
          ),
        );
        return {
          body: {
            series: rows.map((row) => ({
              name: row.name,
              prefix: row.prefix,
              include_year: row.include_year === 1,
              pad_width: Number(row.pad_width),
              start_value: Number(row.start_value),
              next_value: Number(row.next_value),
              scope_level: row.scope_level,
            })),
          },
        };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/numbers/series',
      policy: write,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'pad_width', 'start'],
          properties: {
            name: text(40),
            prefix: text(20, 0),
            include_year: { type: 'boolean' },
            pad_width: { type: 'integer', minimum: 1, maximum: 12 },
            start: { type: 'integer', minimum: 1 },
            scope_level: { type: 'string', enum: ['store', 'tenant'] },
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      scope: ({ body }) => scopeFrom(body),
      handler: guarded(async (ctx) => {
        const { store, numbers, audit } = get();
        const scope = await resolveScope(store, ctx.body);
        const sc = { tenant: scope.tenantId, store: scope.storeId };
        const def = {
          name: ctx.body.name,
          prefix: ctx.body.prefix ?? '',
          include_year: ctx.body.include_year === true,
          pad_width: ctx.body.pad_width,
          start: ctx.body.start,
          scope_level: ctx.body.scope_level ?? 'store',
        };
        const made = await numbers.transaction(sc, async (tx) => {
          const created = await numbers.define(tx, sc, def);
          await audit.record(tx, {
            actor: actorOf(ctx),
            action: 'numbers.series.define',
            target: def.name,
            scope: { tenantId: sc.tenant, storeId: sc.store },
            requestId: ctx.requestId,
            details: {
              prefix: def.prefix,
              include_year: def.include_year,
              pad_width: def.pad_width,
              start: def.start,
              scope_level: def.scope_level,
            },
          });
          return created;
        });
        return { status: 201, body: { name: made.name, scope_level: def.scope_level } };
      }),
    }),
  ];
}

export const routes = createNumbersRoutes(() => {
  throw new Error('the numbers routes are not bound to the kernel');
});
