import { AsyncLocalStorage } from 'node:async_hooks';
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { normalizeScope, PLATFORM_SCOPE, TenancyError } from './scope.mjs';

export const TIME_ZONE_KEY = 'store.time_zone';
const OWNER = 'core';
const DEFAULT = 'default';

export function assertTimeZone(zone) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    throw new TenancyError('bad_time_zone', `unknown time zone ${String(zone).slice(0, 60)}`);
  }
  return zone;
}

/** Creates the default tenant and store once, and records the store time zone. Safe to repeat and to race. */
export async function ensureDefaultScope(
  store,
  { settings, actor, newId = defaultNewId, now = () => new Date(), timeZone = 'UTC' },
) {
  assertTimeZone(timeZone);
  const attempt = () =>
    store.transaction(async (tx) => {
      const at = nowIso(now());
      let created = false;
      let tenant = await tx.get('SELECT id FROM tenants WHERE default_marker = ?', [DEFAULT]);
      if (tenant === null) {
        tenant = { id: newId() };
        await tx.run('INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?)', [
          tenant.id,
          'Default tenant',
          'active',
          DEFAULT,
          at,
        ]);
        created = true;
      }
      let shop = await tx.get('SELECT id FROM stores WHERE tenant_id = ? AND default_marker = ?', [tenant.id, DEFAULT]);
      if (shop === null) {
        shop = { id: newId() };
        await tx.run(
          'INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [shop.id, tenant.id, 'Default store', 'active', DEFAULT, at],
        );
        await settings.set(tx, {
          owner: OWNER,
          key: TIME_ZONE_KEY,
          value: timeZone,
          scope: { tenantId: tenant.id, storeId: shop.id },
          actor,
        });
        created = true;
      }
      return { tenant: tenant.id, store: shop.id, created };
    });
  try {
    return await attempt();
  } catch (error) {
    const code = /** @type {{ code?: string }} */ (error)?.code;
    if (code !== 'store_unique') throw error;
    return attempt(); // another process created the default first; the second pass only reads
  }
}

export async function listScopes(reader) {
  const rows = await reader.all('SELECT tenant_id, id FROM stores WHERE status = ? ORDER BY tenant_id, id', ['active']);
  return [PLATFORM_SCOPE, ...rows.map((row) => normalizeScope({ tenant: row.tenant_id, store: row.id }))];
}

export function createScopeResolver({ store }) {
  /** Per-request override so a publishable key can bind a store without racing concurrent requests. */
  const override = new AsyncLocalStorage();
  let current = PLATFORM_SCOPE;
  async function refresh() {
    const row = await store.get(
      'SELECT t.id AS tenant_id, s.id AS store_id FROM tenants t JOIN stores s ON s.tenant_id = t.id WHERE t.default_marker = ? AND s.default_marker = ?',
      [DEFAULT, DEFAULT],
    );
    current = row === null ? PLATFORM_SCOPE : normalizeScope({ tenant: row.tenant_id, store: row.store_id });
    return current;
  }
  function active() {
    return override.getStore() ?? current;
  }
  return Object.freeze({
    current: () => active(),
    refresh,
    /**
     * Run `fn` with `scope` as the active store for this async chain.
     * @param {{ tenant: string, store: string }} scope
     * @param {() => any} fn
     */
    run(scope, fn) {
      return override.run(normalizeScope(scope), fn);
    },
    supplier: () => (_plugin) => {
      const now = active();
      return { tenant: now.tenant, store: now.store };
    },
  });
}
