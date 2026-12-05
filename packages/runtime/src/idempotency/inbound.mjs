// Once-per-event claim for inbound provider events used by host and core code.
import { nowIso } from '../store/normalize.mjs';
import { normalizeScope, runScoped } from '../tenancy/scope.mjs';

export function createInboundEvents({
  store,
  scope = () => ({ tenant: null, store: null }),
  clock = () => new Date(),
}) {
  async function once(source, eventId) {
    if (typeof source !== 'string' || source === '' || typeof eventId !== 'string' || eventId === '') {
      /** @type {Error & { code?: string }} */
      const error = new Error('source and event id are required');
      error.code = 'bad_input';
      throw error;
    }
    const where = normalizeScope(scope());
    try {
      return await runScoped(store, where, async (tx) => {
        const known = await tx.get(
          'SELECT 1 AS one FROM inbound_events WHERE tenant_id = ? AND store_id = ? AND source = ? AND event_id = ?',
          [where.tenant, where.store, source, eventId],
        );
        if (known !== null) return { first: false };
        await tx.run(
          'INSERT INTO inbound_events (tenant_id, store_id, source, event_id, received_at) VALUES (?, ?, ?, ?, ?)',
          [where.tenant, where.store, source, eventId, nowIso(clock())],
        );
        return { first: true };
      });
    } catch (error) {
      if (/** @type {{ code?: string }} */ (error)?.code === 'store_unique') return { first: false };
      throw error;
    }
  }

  async function purge(olderThanMs) {
    const cutoff = nowIso(new Date(clock().getTime() - olderThanMs));
    return runScoped(store, normalizeScope(scope()), async (tx) => {
      const done = await tx.run('DELETE FROM inbound_events WHERE received_at < ?', [cutoff]);
      return done.changes;
    });
  }

  return { once, purge };
}
