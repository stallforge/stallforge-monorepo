import crypto from 'node:crypto';
import { nowIso } from '../store/normalize.mjs';
import { normalizeScope } from '../tenancy/scope.mjs';

/** A signed 64-bit key for pg_advisory_xact_lock, as decimal text. */
export function advisoryKey(text) {
  const digest = crypto.createHash('sha256').update(`gk:${text}`).digest();
  return BigInt.asIntN(64, digest.readBigUInt64BE(0)).toString();
}

/** Takes the transaction-level advisory lock on PostgreSQL; on SQLite the single writer already serializes. */
export async function txLock(tx, kind, name) {
  if (kind === 'postgres')
    await tx.get('SELECT pg_advisory_xact_lock(CAST(? AS BIGINT)) AS locked', [advisoryKey(name)]);
}

/** Locks held across transactions: a lease row with an owner token and an expiry, scoped by tenant and store. */
export function createLeaseLocks({ store, clock = () => new Date(), scope = () => ({ tenant: null, store: null }) }) {
  const newToken = () => crypto.randomBytes(16).toString('hex');
  const checkTtl = (ttl) => {
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 3600) {
      /** @type {Error & { code?: string }} */
      const error = new Error('ttl_seconds must be a whole number from 1 to 3600');
      error.code = 'bad_input';
      throw error;
    }
  };
  const resolve = (input) => normalizeScope(input?.scope ?? scope());
  return {
    /**
     * @param {{ name?: string, owner?: string, ttl_seconds?: number, scope?: object }} [input]
     */
    async acquire(input = {}) {
      const { name, owner, ttl_seconds: ttlSeconds, scope: inputScope } = input;
      checkTtl(ttlSeconds);
      const ttl = /** @type {number} */ (ttlSeconds);
      const scoped = resolve({ scope: inputScope });
      const at = clock();
      const until = nowIso(new Date(at.getTime() + ttl * 1000));
      const mine = newToken();
      try {
        return await store.transaction(async (tx) => {
          const taken = await tx.run(
            'UPDATE lock_leases SET owner = ?, token = ?, expires_at = ? WHERE tenant_id = ? AND store_id = ? AND name = ? AND expires_at <= ?',
            [owner, mine, until, scoped.tenant, scoped.store, name, nowIso(at)],
          );
          if (taken.changes === 1) return { acquired: true, token: mine };
          const held = await tx.get(
            'SELECT 1 AS one FROM lock_leases WHERE tenant_id = ? AND store_id = ? AND name = ?',
            [scoped.tenant, scoped.store, name],
          );
          if (held !== null) return { acquired: false, token: null };
          await tx.run(
            'INSERT INTO lock_leases (tenant_id, store_id, name, owner, token, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
            [scoped.tenant, scoped.store, name, owner, mine, until],
          );
          return { acquired: true, token: mine };
        });
      } catch (error) {
        if (/** @type {{ code?: string }} */ (error)?.code === 'store_unique') return { acquired: false, token: null };
        throw error;
      }
    },
    /**
     * @param {{ name?: string, token?: string, scope?: object }} [input]
     */
    async release(input = {}) {
      const { name, token, scope: inputScope } = input;
      const scoped = resolve({ scope: inputScope });
      const done = await store.run(
        'DELETE FROM lock_leases WHERE tenant_id = ? AND store_id = ? AND name = ? AND token = ?',
        [scoped.tenant, scoped.store, name, token],
      );
      return { released: done.changes === 1 };
    },
    /**
     * @param {{ name?: string, token?: string, ttl_seconds?: number, scope?: object }} [input]
     */
    async extend(input = {}) {
      const { name, token, ttl_seconds: ttlSeconds, scope: inputScope } = input;
      checkTtl(ttlSeconds);
      const ttl = /** @type {number} */ (ttlSeconds);
      const scoped = resolve({ scope: inputScope });
      const at = clock();
      const done = await store.run(
        'UPDATE lock_leases SET expires_at = ? WHERE tenant_id = ? AND store_id = ? AND name = ? AND token = ? AND expires_at > ?',
        [nowIso(new Date(at.getTime() + ttl * 1000)), scoped.tenant, scoped.store, name, token, nowIso(at)],
      );
      return { extended: done.changes === 1 };
    },
  };
}
