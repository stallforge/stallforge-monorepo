import crypto from 'node:crypto';
import { nowIso } from '../store/normalize.mjs';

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

function requireTtl(ttl) {
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 3600) {
    const error = new Error('ttl_seconds must be a whole number from 1 to 3600');
    error.code = 'bad_input';
    throw error;
  }
  return ttl;
}

/** Locks held across transactions: a lease row with an owner token and an expiry. */
export function createLeaseLocks({ store, clock = () => new Date() }) {
  const newToken = () => crypto.randomBytes(16).toString('hex');
  return {
    async acquire({ name, owner, ttl_seconds: ttl }) {
      requireTtl(ttl);
      const at = clock();
      const until = nowIso(new Date(at.getTime() + ttl * 1000));
      const mine = newToken();
      try {
        return await store.transaction(async (tx) => {
          const taken = await tx.run(
            'UPDATE lock_leases SET owner = ?, token = ?, expires_at = ? WHERE name = ? AND expires_at <= ?',
            [owner, mine, until, name, nowIso(at)],
          );
          if (taken.changes === 1) return { acquired: true, token: mine };
          const held = await tx.get('SELECT 1 AS one FROM lock_leases WHERE name = ?', [name]);
          if (held !== null) return { acquired: false, token: null };
          await tx.run('INSERT INTO lock_leases (name, owner, token, expires_at) VALUES (?, ?, ?, ?)', [
            name,
            owner,
            mine,
            until,
          ]);
          return { acquired: true, token: mine };
        });
      } catch (error) {
        if (error?.code === 'store_unique') return { acquired: false, token: null };
        throw error;
      }
    },
    async release({ name, token }) {
      const done = await store.run('DELETE FROM lock_leases WHERE name = ? AND token = ?', [name, token]);
      return { released: done.changes === 1 };
    },
    async extend({ name, token, ttl_seconds: ttl }) {
      requireTtl(ttl);
      const at = clock();
      const done = await store.run(
        'UPDATE lock_leases SET expires_at = ? WHERE name = ? AND token = ? AND expires_at > ?',
        [nowIso(new Date(at.getTime() + ttl * 1000)), name, token, nowIso(at)],
      );
      return { extended: done.changes === 1 };
    },
  };
}
