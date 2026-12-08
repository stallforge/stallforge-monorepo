// Shared helpers for staff admin routes: error mapping and tenant/store scope resolution.
import { toHttpError as rbacToHttp } from '../rbac/errors.mjs';
import { HttpError, isListedCode } from './errors.mjs';

const TO_BAD_INPUT = new Set([
  'settings_invalid',
  'vault_invalid',
  'bad_scope',
  'bad_time_zone',
  'bad_mode',
  'bad_metadata',
  'unknown_setting',
  'bad_setting_value',
]);
const TO_UNAVAILABLE = new Set(['vault_key_missing', 'vault_decrypt_failed']);

export function actorOf(ctx) {
  return { type: ctx.actor.type, id: ctx.actor.id, superuser: ctx.actor.superuser === true };
}

export function toHttp(error) {
  if (error instanceof HttpError) return error;
  const mapped = rbacToHttp(error);
  if (mapped instanceof HttpError) return mapped;
  const code = error?.code;
  if (TO_BAD_INPUT.has(code)) return new HttpError('bad_input', String(error.message).slice(0, 300));
  if (TO_UNAVAILABLE.has(code)) return new HttpError('unavailable', String(error.message).slice(0, 300));
  if (isListedCode(code) && code !== 'internal_error') {
    return new HttpError(code, String(error.message).slice(0, 300), { details: error.details ?? undefined });
  }
  return error;
}

export const guarded = (fn) => async (ctx) => {
  try {
    return await fn(ctx);
  } catch (error) {
    throw toHttp(error);
  }
};

/** Resolve tenant/store ids from the request, or the default store when none are given. */
export async function resolveScope(store, ids, { tenantOnly = false } = {}) {
  const tenantId = ids?.tenant_id;
  const storeId = ids?.store_id;
  if (storeId !== undefined && tenantId === undefined) {
    throw new HttpError('bad_input', 'store_id needs tenant_id.');
  }
  if (tenantId !== undefined && storeId !== undefined) {
    const row = await store.get(`SELECT id FROM stores WHERE id = ? AND tenant_id = ? AND status = 'active'`, [
      storeId,
      tenantId,
    ]);
    if (row === null) throw new HttpError('not_found', 'No such active store.');
    return { tenantId, storeId };
  }
  if (tenantId !== undefined) {
    if (!tenantOnly) throw new HttpError('bad_input', 'tenant_id alone is not allowed here; send store_id too.');
    const row = await store.get(`SELECT id FROM tenants WHERE id = ? AND status = 'active'`, [tenantId]);
    if (row === null) throw new HttpError('not_found', 'No such active tenant.');
    return { tenantId, storeId: null };
  }
  const row = await store.get(
    `SELECT t.id AS tenant_id, s.id AS store_id
       FROM tenants t
       JOIN stores s ON s.tenant_id = t.id
      WHERE t.default_marker = 'default' AND s.default_marker = 'default'`,
  );
  if (row === null) throw new HttpError('precondition_failed', 'No default store exists yet.');
  return { tenantId: row.tenant_id, storeId: row.store_id };
}
