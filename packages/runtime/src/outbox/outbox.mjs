// Domain event outbox. append() writes inside the caller's transaction; a relay claims, delivers and completes.
import { StoreError } from '../store/errors.mjs';
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { normalizeScope, runScoped } from '../tenancy/scope.mjs';

export const DEFAULTS = Object.freeze({
  batch: 50,
  leaseMs: 30_000,
  maxAttempts: 8,
  baseBackoffMs: 2_000,
  maxBackoffMs: 600_000,
  keepDoneMs: 86_400_000,
  keepProcessedMs: 604_800_000,
});
const NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,4}$/;
const MAX_PAYLOAD_BYTES = 262_144;
const COLUMNS =
  'id, tenant_id, store_id, entity_type, entity_id, entity_version, name, source, payload_json, status, attempts, available_at, claimed_by, claimed_until, last_error, created_at, done_at';

export const backoffMs = (attempts, cfg = DEFAULTS) =>
  Math.min(cfg.maxBackoffMs, cfg.baseBackoffMs * 2 ** Math.max(0, attempts - 1));

// Claimable: pending, due, not leased, and no lower version of the same entity still unfinished. A dead lower version
// blocks too, until it is requeued: order is kept over liveness.
const CLAIMABLE = `o.status = 'pending' AND o.available_at <= ? AND (o.claimed_until IS NULL OR o.claimed_until <= ?)
  AND NOT EXISTS (SELECT 1 FROM event_outbox older WHERE older.tenant_id = o.tenant_id AND older.store_id = o.store_id
    AND older.entity_type = o.entity_type AND older.entity_id = o.entity_id
    AND older.entity_version < o.entity_version AND older.status <> 'done')`;

const BLOCKED = `o.status = 'pending'
  AND EXISTS (SELECT 1 FROM event_outbox older WHERE older.tenant_id = o.tenant_id AND older.store_id = o.store_id
    AND older.entity_type = o.entity_type AND older.entity_id = o.entity_id
    AND older.entity_version < o.entity_version AND older.status <> 'done')`;

export function createOutbox({ store, clock = () => new Date(), newId = defaultNewId, options = {} }) {
  const cfg = { ...DEFAULTS, ...options };
  const now = () => nowIso(clock());
  const later = (ms) => nowIso(new Date(clock().getTime() + ms));

  function normalize(event) {
    if (!NAME.test(event?.name ?? '')) throw new StoreError('store_misuse', 'the event name is not valid');
    const payload = JSON.stringify(event.payload ?? null);
    if (payload === undefined || Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES)
      throw new StoreError('store_misuse', 'the event payload is not JSON or is too large');
    const id = newId();
    const entity = event.entity ?? { type: 'event', id, version: 1 };
    if (!Number.isInteger(entity.version) || entity.version < 1)
      throw new StoreError('store_misuse', 'the entity version must be a whole number of at least 1');
    return {
      id,
      scope: normalizeScope(event.scope),
      entity,
      name: event.name,
      source: String(event.source ?? 'core'),
      payload,
    };
  }

  /** With a transaction the event joins it (the transaction must carry the same scope); without one it gets its own. */
  async function append(tx, event) {
    const row = normalize(event);
    const write = (writer) =>
      writer.run(
        `INSERT INTO event_outbox (id, tenant_id, store_id, entity_type, entity_id, entity_version, name, source, payload_json, status, attempts, available_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
        [
          row.id,
          row.scope.tenant,
          row.scope.store,
          row.entity.type,
          row.entity.id,
          row.entity.version,
          row.name,
          row.source,
          row.payload,
          now(),
          now(),
        ],
      );
    if (tx) await write(tx);
    else await runScoped(store, row.scope, write);
    return row.id;
  }

  /** Leases up to `limit` claimable events. On PostgreSQL concurrent claimers skip rows another one holds. */
  async function claim(scope, runnerId, limit = cfg.batch) {
    const at = now();
    return runScoped(store, scope, async (tx) => {
      const lock = store.kind === 'postgres' ? ' FOR UPDATE SKIP LOCKED' : '';
      const found = await tx.all(
        `SELECT o.id FROM event_outbox o WHERE ${CLAIMABLE} ORDER BY o.created_at, o.id LIMIT ?${lock}`,
        [at, at, limit],
      );
      const ids = found.map((row) => row.id);
      if (ids.length === 0) return [];
      const marks = ids.map(() => '?').join(', ');
      await tx.run(
        `UPDATE event_outbox SET claimed_by = ?, claimed_until = ? WHERE id IN (${marks}) AND status = 'pending' AND (claimed_until IS NULL OR claimed_until <= ?)`,
        [runnerId, later(cfg.leaseMs), ...ids, at],
      );
      return tx.all(
        `SELECT ${COLUMNS} FROM event_outbox WHERE id IN (${marks}) AND claimed_by = ? ORDER BY created_at, id`,
        [...ids, runnerId],
      );
    });
  }

  const complete = (scope, id, runnerId) =>
    runScoped(store, scope, (tx) =>
      tx.run(
        "UPDATE event_outbox SET status = 'done', done_at = ?, claimed_until = NULL WHERE id = ? AND status = 'pending' AND claimed_by = ?",
        [now(), id, runnerId],
      ),
    );

  async function fail(scope, row, code, runnerId) {
    const attempts = Number(row.attempts) + 1;
    const dead = attempts >= cfg.maxAttempts;
    const result = await runScoped(store, scope, (tx) =>
      tx.run(
        "UPDATE event_outbox SET attempts = ?, status = ?, available_at = ?, claimed_by = NULL, claimed_until = NULL, last_error = ? WHERE id = ? AND status = 'pending' AND claimed_by = ?",
        [
          attempts,
          dead ? 'dead' : 'pending',
          later(backoffMs(attempts, cfg)),
          String(code).slice(0, 80),
          row.id,
          runnerId,
        ],
      ),
    );
    if ((result?.changes ?? 0) === 0) return { dead: false, lost: true };
    return { dead };
  }

  const requeue = (scope, id) =>
    runScoped(store, scope, (tx) =>
      tx.run(
        "UPDATE event_outbox SET status = 'pending', attempts = 0, available_at = ?, last_error = NULL WHERE id = ? AND status = 'dead'",
        [now(), id],
      ),
    );

  async function prune(scope) {
    const doneBefore = nowIso(new Date(clock().getTime() - cfg.keepDoneMs));
    const seenBefore = nowIso(new Date(clock().getTime() - cfg.keepProcessedMs));
    return runScoped(store, scope, async (tx) => {
      const events = await tx.run("DELETE FROM event_outbox WHERE status = 'done' AND done_at < ?", [doneBefore]);
      const processed = await tx.run('DELETE FROM processed_events WHERE processed_at < ?', [seenBefore]);
      return { events: events.changes, processed: processed.changes };
    });
  }

  async function counts(scope) {
    const rows = await runScoped(store, scope, (tx) =>
      tx.all('SELECT status, COUNT(*) AS n FROM event_outbox GROUP BY status', []),
    );
    const out = { pending: 0, done: 0, dead: 0, blocked: 0 };
    for (const row of rows) out[row.status] = Number(row.n);
    const blocked = await runScoped(store, scope, (tx) =>
      tx.get(`SELECT COUNT(*) AS n FROM event_outbox o WHERE ${BLOCKED}`, []),
    );
    out.blocked = Number(blocked?.n ?? 0);
    return out;
  }

  return { append, claim, complete, fail, requeue, prune, counts };
}
