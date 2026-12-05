import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { normalizeScope, runScoped } from '../tenancy/scope.mjs';

const QUEUE = /^[a-z][a-z0-9_.-]{0,63}$/;
const MAX_PAYLOAD = 262_144;

export function createDatabaseQueue({
  store,
  clock = () => new Date(),
  newId = defaultNewId,
  scope = () => ({ tenant: null, store: null }),
}) {
  const now = () => nowIso(clock());
  const later = (seconds) => nowIso(new Date(clock().getTime() + seconds * 1000));

  async function enqueue(input) {
    if (typeof input?.queue !== 'string' || !QUEUE.test(input.queue)) {
      /** @type {Error & { code?: string }} */
      const error = new Error('queue name is not valid');
      error.code = 'bad_input';
      throw error;
    }
    const payload = JSON.stringify(input.payload ?? null);
    if (payload === undefined || Buffer.byteLength(payload) > MAX_PAYLOAD) {
      /** @type {Error & { code?: string }} */
      const error = new Error('payload is too large');
      error.code = 'payload_too_large';
      throw error;
    }
    const scoped = normalizeScope(input.scope ?? scope());
    const delay = Number.isInteger(input.delay_seconds) ? input.delay_seconds : 0;
    const dedupe = input.dedupe_key ?? null;
    if (dedupe !== null) {
      const existing = await runScoped(store, scoped, (tx) =>
        tx.get('SELECT id FROM job_queue WHERE tenant_id = ? AND store_id = ? AND queue = ? AND dedupe_key = ?', [
          scoped.tenant,
          scoped.store,
          input.queue,
          dedupe,
        ]),
      );
      if (existing !== null) return { message_id: existing.id, duplicate: true };
    }
    const id = newId();
    try {
      await runScoped(store, scoped, (tx) =>
        tx.run(
          `INSERT INTO job_queue (id, tenant_id, store_id, queue, payload_json, dedupe_key, attempts, available_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [id, scoped.tenant, scoped.store, input.queue, payload, dedupe, later(delay), now()],
        ),
      );
      return { message_id: id, duplicate: false };
    } catch (error) {
      if (/** @type {{ code?: string }} */ (error)?.code !== 'store_unique' || dedupe === null) throw error;
      const existing = await runScoped(store, scoped, (tx) =>
        tx.get('SELECT id FROM job_queue WHERE tenant_id = ? AND store_id = ? AND queue = ? AND dedupe_key = ?', [
          scoped.tenant,
          scoped.store,
          input.queue,
          dedupe,
        ]),
      );
      return { message_id: existing.id, duplicate: true };
    }
  }

  async function reserve(input) {
    const scoped = normalizeScope(input.scope ?? scope());
    const max = input.max ?? 1;
    const visibility = input.visibility_seconds ?? 30;
    const at = now();
    const until = later(visibility);
    return runScoped(store, scoped, async (tx) => {
      const lock = store.kind === 'postgres' ? ' FOR UPDATE SKIP LOCKED' : '';
      const found = await tx.all(
        `SELECT id FROM job_queue WHERE tenant_id = ? AND store_id = ? AND queue = ?
           AND available_at <= ? AND (reserved_until IS NULL OR reserved_until <= ?)
         ORDER BY created_at, id LIMIT ?${lock}`,
        [scoped.tenant, scoped.store, input.queue, at, at, max],
      );
      const ids = found.map((row) => row.id);
      if (ids.length === 0) return [];
      const marks = ids.map(() => '?').join(', ');
      await tx.run(`UPDATE job_queue SET reserved_until = ?, attempts = attempts + 1 WHERE id IN (${marks})`, [
        until,
        ...ids,
      ]);
      const rows = await tx.all(
        `SELECT id, payload_json, attempts FROM job_queue WHERE id IN (${marks}) ORDER BY created_at, id`,
        ids,
      );
      return rows.map((row) => ({
        message_id: row.id,
        payload: JSON.parse(row.payload_json),
        attempt: Number(row.attempts),
      }));
    });
  }

  async function acknowledge(input) {
    const scoped = normalizeScope(input.scope ?? scope());
    const at = now();
    return runScoped(store, scoped, async (tx) => {
      const done = await tx.run(
        'DELETE FROM job_queue WHERE id = ? AND reserved_until IS NOT NULL AND reserved_until > ?',
        [input.message_id, at],
      );
      return { acknowledged: done.changes === 1 };
    });
  }

  async function depth(input) {
    const scoped = normalizeScope(input.scope ?? scope());
    const at = now();
    return runScoped(store, scoped, async (tx) => {
      const ready = await tx.get(
        `SELECT COUNT(*) AS n FROM job_queue WHERE tenant_id = ? AND store_id = ? AND queue = ?
           AND available_at <= ? AND (reserved_until IS NULL OR reserved_until <= ?)`,
        [scoped.tenant, scoped.store, input.queue, at, at],
      );
      const reserved = await tx.get(
        `SELECT COUNT(*) AS n FROM job_queue WHERE tenant_id = ? AND store_id = ? AND queue = ?
           AND reserved_until IS NOT NULL AND reserved_until > ?`,
        [scoped.tenant, scoped.store, input.queue, at],
      );
      return { ready: Number(ready.n), reserved: Number(reserved.n) };
    });
  }

  return { enqueue, reserve, acknowledge, depth };
}
