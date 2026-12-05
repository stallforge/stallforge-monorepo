// The cache slot over an in-process cache plus a polled invalidation table, so several processes drop the same entries.
import crypto from 'node:crypto';
import { newId, nowIso } from '../store/normalize.mjs';

/** @param {{ cache: any, store: any, instanceId?: string, clock?: () => Date, pollMs?: number, overlapMs?: number, keepMs?: number, defaultTtlSeconds?: number, log?: { warn: Function } }} options */
export function createSharedCache({
  cache,
  store,
  instanceId = crypto.randomUUID(),
  clock = () => new Date(),
  pollMs = 1000,
  overlapMs = 10_000,
  keepMs = 600_000,
  defaultTtlSeconds = 300,
  log = { warn() {} },
}) {
  let cursor = clock().getTime();
  let lastOk = cursor;
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  const seen = new Map();

  async function publish(kind, key) {
    if (store.kind !== 'postgres') return;
    await store.run(
      'INSERT INTO cache_invalidations (id, cache_key, kind, origin, created_at) VALUES (?, ?, ?, ?, ?)',
      [newId(), key, kind, instanceId, nowIso(clock())],
    );
  }

  async function poll() {
    if (store.kind !== 'postgres') return 0;
    const rows = await store.all(
      'SELECT id, cache_key, kind, origin, created_at FROM cache_invalidations WHERE created_at >= ? ORDER BY created_at, id',
      [nowIso(new Date(cursor - overlapMs))],
    );
    if (clock().getTime() - lastOk > overlapMs) await cache.clear({});
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      const at = Date.parse(row.created_at);
      // Apply before recording the cursor so a failed delete is retried on the next poll.
      if (row.origin !== instanceId) {
        if (row.kind === 'key') await cache.delete({ key: row.cache_key });
        else await cache.clear(row.kind === 'all' ? {} : { prefix: row.cache_key });
      }
      seen.set(row.id, at);
      cursor = Math.max(cursor, at);
    }
    for (const [id, at] of seen) if (at < cursor - overlapMs) seen.delete(id);
    lastOk = clock().getTime();
    await store.run('DELETE FROM cache_invalidations WHERE created_at < ?', [
      nowIso(new Date(clock().getTime() - keepMs)),
    ]);
    return rows.length;
  }

  return {
    get: (input) => cache.get(input),
    set: (input) => cache.set({ ...input, ttl_seconds: input.ttl_seconds ?? defaultTtlSeconds }),
    async delete(input) {
      const out = await cache.delete(input);
      await publish('key', input.key);
      return out;
    },
    async clear(input = {}) {
      const out = await cache.clear(input);
      await publish(input.prefix === undefined ? 'all' : 'prefix', input.prefix ?? '');
      return out;
    },
    poll,
    start() {
      if (timer !== null) return;
      timer = setInterval(
        () =>
          poll().catch((error) =>
            log.warn('cache_poll_failed', { code: /** @type {{ code?: string }} */ (error)?.code ?? 'failed' }),
          ),
        pollMs,
      );
      timer.unref?.();
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
    stats: () => ({ ...cache.stats(), seen: seen.size }),
  };
}
