// Scope helpers: the one place that decides what a tenant and store pair looks like on the way to the database.
export class TenancyError extends Error {
  /** @param {string} code @param {string} message @param {object | null} [details] */
  constructor(code, message, details = null) {
    super(message);
    this.name = 'TenancyError';
    this.code = code;
    this.details = details;
  }
}

export const PLATFORM_SCOPE = Object.freeze({ tenant: 'platform', store: 'platform' });
export const TENANT_WIDE_STORE = '-';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** Both parts null: the platform scope. Tenant with a null store: tenant-wide. Anything else must be two valid ids. */
export function normalizeScope(scope) {
  const tenant = scope?.tenant ?? null;
  const store = scope?.store ?? null;
  if (tenant === null && store === null) return PLATFORM_SCOPE;
  if (tenant === null) throw new TenancyError('bad_scope', 'a store scope needs a tenant');
  // Structural match: worker bundles and callers may hold a different object identity
  // for the same platform sentinel values.
  if (tenant === PLATFORM_SCOPE.tenant) {
    if (store === PLATFORM_SCOPE.store) return PLATFORM_SCOPE;
    throw new TenancyError('bad_scope', 'the platform tenant id is reserved');
  }
  const parts = store === null ? [tenant] : [tenant, store];
  for (const part of parts) {
    if (typeof part !== 'string' || !ID.test(part))
      throw new TenancyError('bad_scope', 'a tenant or store id is not valid');
  }
  return Object.freeze({ tenant, store: store ?? TENANT_WIDE_STORE });
}

export function toSlotScope(scope) {
  const normal = normalizeScope(scope);
  return { tenant_id: normal.tenant, store_id: normal.store };
}

/** One transaction whose database session carries the scope; row-level security reads it from there. */
export function runScoped(store, scope, fn) {
  return store.transaction(fn, { scope: toSlotScope(scope) });
}
