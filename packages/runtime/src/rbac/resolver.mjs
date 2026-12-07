// Resolves an actor's grants from the database and caches them. The cache key carries a generation counter that every change to
// roles, role policies or assignments moves in the same transaction, so a changed grant is never served from an old entry.
const STATE = 'rbac';
const EMPTY = Object.freeze({ superuser: false, entries: Object.freeze([]) });
const GRANTS = `SELECT rp.policy AS policy, asg.tenant_id AS tenant_id, asg.store_id AS store_id, asg.narrowing_json AS narrowing_json
  FROM actors a
  JOIN assignments asg ON asg.actor_id = a.id
  JOIN role_policies rp ON rp.role_id = asg.role_id
  WHERE a.id = ? AND a.actor_type = ? AND a.status = 'active'`;

export function createResolver({ store, cache, ttlSeconds = 300 }) {
  let generation = 1;

  // Call inside the transaction that changes grants. The in-process generation moves after COMMIT only, so a rollback leaves it.
  async function bump(tx) {
    const done = await tx.run(
      'UPDATE rbac_state SET permissions_generation = permissions_generation + 1 WHERE id = ?',
      [STATE],
    );
    if (done.changes === 0)
      await tx.run('INSERT INTO rbac_state (id, permissions_generation) VALUES (?, ?)', [STATE, 2]);
    const next = Number(
      (await tx.get('SELECT permissions_generation FROM rbac_state WHERE id = ?', [STATE])).permissions_generation,
    );
    tx.afterCommit(() => {
      generation = Math.max(generation, next);
    });
    return next;
  }

  // For a second process or a restart: adopt the database's generation (a missing row means 1).
  async function syncGeneration(reader = store) {
    const row = await reader.get('SELECT permissions_generation FROM rbac_state WHERE id = ?', [STATE]);
    generation = Math.max(generation, row === null ? 1 : Number(row.permissions_generation));
    return generation;
  }

  async function resolve(actor) {
    if (typeof actor?.id !== 'string' || typeof actor?.type !== 'string') return EMPTY;
    const key = `perm:${generation}:${actor.type}:${actor.id}`;
    const hit = await cache.get({ key });
    if (hit.found) return hit.value;
    const seen = new Set();
    const entries = [];
    for (const row of await store.all(GRANTS, [actor.id, actor.type])) {
      const id = `${row.policy}|${row.tenant_id}|${row.store_id}|${row.narrowing_json ?? ''}`;
      if (seen.has(id)) continue;
      seen.add(id);
      entries.push({
        p: row.policy,
        t: row.tenant_id,
        s: row.store_id,
        n: row.narrowing_json === null ? null : JSON.parse(row.narrowing_json),
      });
    }
    const value = {
      superuser: entries.some((entry) => entry.p === '*:*' && entry.t === null && entry.s === null && entry.n === null),
      entries,
    };
    try {
      await cache.set({ key, value, ttl_seconds: ttlSeconds });
    } catch (error) {
      if (error?.code !== 'payload_too_large') throw error;
    }
    return value;
  }

  return { resolve, bump, syncGeneration, generation: () => generation };
}
