// Resolves the target tenant/store scope for an authenticated store-scoped HTTP request.
import { HttpError } from '../http/errors.mjs';
import { PLATFORM_SCOPE } from './scope.mjs';

const SCOPE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const TENANT_HEADER = 'x-tenant-id';
export const STORE_HEADER = 'x-store-id';

function readHeader(headers, name) {
  const raw = headers?.[name];
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (text.length === 0) return null;
  if (!SCOPE_ID.test(text)) {
    throw new HttpError('bad_input', `The ${name} header is not a valid scope id.`);
  }
  return text;
}

export async function verifyActiveStore(store, { tenantId, storeId }) {
  if (typeof tenantId !== 'string' || typeof storeId !== 'string') {
    throw new HttpError('not_found', 'No such active store.');
  }
  const row = await store.get(
    `SELECT s.id
       FROM stores s
       JOIN tenants t ON t.id = s.tenant_id
      WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active' AND t.status = 'active'`,
    [storeId, tenantId],
  );
  if (row === null) {
    throw new HttpError('not_found', 'No such active store.');
  }
}

/**
 * Resolves the target `{ tenantId, storeId, fromHeaders }` for a store-scoped route:
 *   1. Explicit `X-Tenant-Id` and `X-Store-Id` headers (must be sent as a pair).
 *   2. Secret API key scope (`actor.scope`).
 *   3. Single-store non-superuser staff assignment (when all grants target one `(tenant_id, store_id)`).
 *   4. The instance default store from `requestScope()`.
 *
 * @param {{
 *   store: { get(sql: string, params: unknown[]): Promise<Record<string, any> | null> },
 *   rbac?: { resolver?: { resolve(actor: unknown): Promise<{ superuser: boolean, entries: Array<{ p: string, t: string | null, s: string | null }> }> } } | null,
 *   requestScope?: (() => { tenant: string | null, store: string | null }) | null,
 * }} options
 */
export function createStoreScopeResolver({ store, rbac = null, requestScope = null }) {
  return async function resolveStoreScope({ headers, actor }) {
    const headerTenant = readHeader(headers, TENANT_HEADER);
    const headerStore = readHeader(headers, STORE_HEADER);
    if ((headerTenant !== null) !== (headerStore !== null)) {
      throw new HttpError('bad_input', 'X-Tenant-Id and X-Store-Id headers must be sent together.');
    }

    if (headerTenant !== null && headerStore !== null) {
      return {
        tenantId: headerTenant,
        storeId: headerStore,
        fromHeaders: true,
        verifyActive: () => verifyActiveStore(store, { tenantId: headerTenant, storeId: headerStore }),
      };
    }

    if (typeof actor?.scope?.store_id === 'string' && actor.scope.store_id !== '') {
      const storeId = actor.scope.store_id;
      let tenantId =
        typeof actor.scope.tenant_id === 'string' && actor.scope.tenant_id !== '' ? actor.scope.tenant_id : null;
      if (tenantId === null) {
        const row = await store.get(`SELECT tenant_id FROM stores WHERE id = ? AND status = 'active'`, [storeId]);
        tenantId = row?.tenant_id ?? null;
      }
      return {
        tenantId,
        storeId,
        fromHeaders: false,
        verifyActive: () => verifyActiveStore(store, { tenantId, storeId }),
      };
    }

    if (actor?.type === 'staff' && actor?.superuser !== true && typeof rbac?.resolver?.resolve === 'function') {
      const resolved = await rbac.resolver.resolve(actor);
      const entries = resolved?.entries ?? [];
      if (entries.length > 0 && entries.every((entry) => entry.t !== null && entry.s !== null)) {
        const keys = new Set(entries.map((entry) => `${entry.t}|${entry.s}`));
        if (keys.size === 1) {
          const single = entries[0];
          return {
            tenantId: single.t,
            storeId: single.s,
            fromHeaders: false,
            verifyActive: () => verifyActiveStore(store, { tenantId: single.t, storeId: single.s }),
          };
        }
      }
    }

    const active = typeof requestScope === 'function' ? requestScope() : null;
    if (
      active &&
      typeof active.tenant === 'string' &&
      typeof active.store === 'string' &&
      !(active.tenant === PLATFORM_SCOPE.tenant && active.store === PLATFORM_SCOPE.store)
    ) {
      return {
        tenantId: active.tenant,
        storeId: active.store,
        fromHeaders: false,
      };
    }

    return { tenantId: null, storeId: null, fromHeaders: false };
  };
}
