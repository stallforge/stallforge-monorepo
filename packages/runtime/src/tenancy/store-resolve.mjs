// Store resolution for public requests: the publishable key first, the request host only when no key was sent.
// A key that is sent but unknown, revoked or malformed never falls back to the host, so a bad key cannot pick a store.
import { hashToken, randomToken, tokenMatches } from '../crypto/tokens.mjs';

const KEY = /^pk_[A-Za-z0-9_-]{43}$/;
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const LIST_LIMIT = 200;

/** A new key: shown once, stored as `hash`. 32 random bytes in base64url make 43 characters. */
export function newKey() {
  const key = `pk_${randomToken(32)}`;
  return { key, hash: hashToken(key), prefix: key.slice(0, 8) };
}

function parseList(text) {
  try {
    const value = JSON.parse(text);
    if (Array.isArray(value) && value.length <= LIST_LIMIT && value.every((item) => typeof item === 'string'))
      return value;
  } catch {
    // a damaged list is treated as empty, which allows nothing
  }
  return [];
}

export function normalizeHost(host) {
  if (typeof host !== 'string') return null;
  const lower = host.trim().toLowerCase();
  return lower.length > 0 && lower.length <= 255 && HOST.test(lower) ? lower : null;
}

async function byKey(store, key) {
  if (typeof key !== 'string' || !KEY.test(key)) return null;
  const hash = hashToken(key);
  const row = await store.get(
    `SELECT k.id, k.for_tenant, k.for_store, k.key_hash, k.allowed_origins, k.allowed_routes
       FROM publishable_keys k
       JOIN stores s ON s.id = k.for_store AND s.tenant_id = k.for_tenant AND s.status = 'active'
       JOIN tenants t ON t.id = k.for_tenant AND t.status = 'active'
      WHERE k.key_hash = ? AND k.status = 'active' AND k.revoked_at IS NULL`,
    [hash],
  );
  // The lookup is by hash; the constant-time comparison confirms it so a row is never trusted on the index alone.
  if (row === null || !tokenMatches(key, row.key_hash)) return null;
  return {
    via: 'key',
    tenant: row.for_tenant,
    store: row.for_store,
    keyId: row.id,
    allowedOrigins: parseList(row.allowed_origins),
    allowedRoutes: parseList(row.allowed_routes),
  };
}

async function byHost(store, host) {
  const name = normalizeHost(host);
  if (name === null) return null;
  const row = await store.get(
    `SELECT h.for_tenant, h.for_store
       FROM store_hosts h
       JOIN stores s ON s.id = h.for_store AND s.tenant_id = h.for_tenant AND s.status = 'active'
       JOIN tenants t ON t.id = h.for_tenant AND t.status = 'active'
      WHERE h.host = ?`,
    [name],
  );
  return row === null ? null : { via: 'host', tenant: row.for_tenant, store: row.for_store };
}

/**
 * @param {{ get(sql: string, params: unknown[]): Promise<Record<string, any> | null> }} store
 * @param {{ key?: string | null, host?: string | null }} input
 * @returns {Promise<{ via: 'key' | 'host', tenant: string, store: string, keyId?: string, allowedOrigins?: string[], allowedRoutes?: string[] } | null>}
 */
export async function resolveStore(store, { key, host } = {}) {
  // "Sent" means present at all, including an empty value.
  if (key !== undefined && key !== null) return byKey(store, key);
  return byHost(store, host);
}
