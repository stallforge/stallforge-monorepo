// The audit writer. record(tx, entry) needs a transaction handle, so a security entry commits or rolls back with the
// change it describes. Only a short list of low-value access actions may use the bounded in-memory buffer.
import { redact } from '../log/redact.mjs';
import { newId as defaultNewId } from '../store/normalize.mjs';

export class AuditError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuditError';
    this.code = code;
  }
}

export const ACTOR_TYPES = Object.freeze(['staff', 'team', 'api-key', 'partner', 'plugin', 'system', 'anonymous']);
export const OUTCOMES = Object.freeze(['success', 'denied', 'failure']);
export const BUFFERABLE_ACTIONS = Object.freeze(['access.read', 'access.list']);
const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/;
const MAX_DETAILS_BYTES = 16384;
const INSERT =
  'INSERT INTO audit_log (id, occurred_at, actor_type, actor_id, action, target, tenant_id, store_id, outcome, details_json, request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
const COLUMNS =
  'id, occurred_at, actor_type, actor_id, action, target, tenant_id, store_id, outcome, details_json, request_id';
const params = (row) => [
  row.id,
  row.at,
  row.actorType,
  row.actorId,
  row.action,
  row.target,
  row.tenantId,
  row.storeId,
  row.outcome,
  row.detailsJson,
  row.requestId,
];

const bad = (message) => new AuditError('audit_invalid', message);
const text = (value, name, max) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value === '' || value.length > max)
    throw bad(`${name} must be text of 1 to ${max} characters`);
  return value;
};

// entry: { actor: { type, id? }, action, target?, scope?: { tenantId?, storeId? }, outcome = 'success', details?, requestId? }
export function normalizeEntry(entry, { newId, now }) {
  if (entry === null || typeof entry !== 'object') throw bad('an audit entry must be an object');
  const actor = entry.actor ?? {};
  if (!ACTOR_TYPES.includes(actor.type)) throw bad(`actor.type must be one of ${ACTOR_TYPES.join(', ')}`);
  if (typeof entry.action !== 'string' || entry.action.length > 100 || !ACTION.test(entry.action)) {
    throw bad('action must look like area.verb in lower case');
  }
  const outcome = entry.outcome ?? 'success';
  if (!OUTCOMES.includes(outcome)) throw bad(`outcome must be one of ${OUTCOMES.join(', ')}`);
  const tenantId = text(entry.scope?.tenantId, 'scope.tenantId', 200);
  const storeId = text(entry.scope?.storeId, 'scope.storeId', 200);
  if (storeId !== null && tenantId === null) throw bad('a store scope needs a tenant id');
  let detailsJson = JSON.stringify(redact(entry.details ?? {}));
  const bytes = Buffer.byteLength(detailsJson);
  if (bytes > MAX_DETAILS_BYTES) detailsJson = JSON.stringify({ truncated: true, bytes });
  return {
    id: newId(),
    at: now(),
    actorType: actor.type,
    actorId: text(actor.id, 'actor.id', 200),
    action: entry.action,
    target: text(entry.target, 'target', 300),
    tenantId,
    storeId,
    outcome,
    detailsJson,
    requestId: text(entry.requestId, 'requestId', 100),
  };
}

const toPublic = (row) => ({
  id: row.id,
  at: row.at,
  actor: { type: row.actorType, id: row.actorId },
  action: row.action,
  target: row.target,
  scope: { tenantId: row.tenantId, storeId: row.storeId },
  outcome: row.outcome,
  details: JSON.parse(row.detailsJson),
  requestId: row.requestId,
});

const fromDb = (row) =>
  toPublic({
    id: row.id,
    at: row.occurred_at,
    actorType: row.actor_type,
    actorId: row.actor_id,
    action: row.action,
    target: row.target,
    tenantId: row.tenant_id,
    storeId: row.store_id,
    outcome: row.outcome,
    detailsJson: row.details_json,
    requestId: row.request_id,
  });

export function createAudit({
  store,
  newId = defaultNewId,
  clock = () => new Date(),
  retentionDays = 365,
  bufferMax = 500,
  onSinkError = () => {},
  onFlushError = () => {},
}) {
  const sinks = new Map();
  const buffer = [];
  let flushChain = Promise.resolve();
  let sinkFailures = 0;
  let closed = false;
  const now = () => clock().toISOString();

  // Detached on purpose: a slow or failing sink must never delay or undo a commit.
  function deliver(entry) {
    for (const sink of sinks.values()) {
      Promise.resolve()
        .then(() => sink.handle(structuredClone(entry)))
        .catch((error) => {
          sinkFailures += 1;
          onSinkError(sink.name, error);
        });
    }
  }

  async function record(tx, entry) {
    if (tx?.inTransaction !== true) {
      throw new AuditError(
        'audit_requires_transaction',
        'audit.record needs a transaction handle so the entry commits with the change it describes',
      );
    }
    const row = normalizeEntry(entry, { newId, now });
    await tx.run(INSERT, params(row));
    const entryCopy = toPublic(row);
    tx.afterCommit(() => deliver(entryCopy));
    return { id: row.id };
  }

  // Own transaction: for entries with no surrounding change, such as a rejected capability call or a failed sign-in.
  const recordNow = (entry) => store.transaction((tx) => record(tx, entry));

  function flush() {
    const work = async () => {
      if (buffer.length === 0) return 0;
      const rows = buffer.splice(0, buffer.length);
      try {
        await store.transaction(async (tx) => {
          for (const row of rows) await tx.run(INSERT, params(row));
          const copies = rows.map(toPublic);
          tx.afterCommit(() => copies.forEach(deliver));
        });
      } catch (error) {
        buffer.unshift(...rows);
        if (buffer.length > bufferMax * 4) buffer.splice(0, buffer.length - bufferMax * 4);
        throw error;
      }
      return rows.length;
    };
    const run = flushChain.catch(() => undefined).then(work);
    flushChain = run.catch(() => undefined);
    return run;
  }

  function recordBuffered(entry) {
    if (closed) throw new AuditError('audit_closed', 'the audit writer is closed');
    if (!BUFFERABLE_ACTIONS.includes(entry?.action)) {
      throw new AuditError(
        'audit_not_bufferable',
        `action ${entry?.action} is security relevant and must be recorded with a transaction`,
      );
    }
    buffer.push(normalizeEntry(entry, { newId, now }));
    if (buffer.length >= bufferMax) flush().catch(onFlushError);
  }

  async function list({ action, actorId, limit = 100, afterId } = {}, reader = store) {
    const where = [];
    const args = [];
    if (action) {
      where.push('action = ?');
      args.push(action);
    }
    if (actorId) {
      where.push('actor_id = ?');
      args.push(actorId);
    }
    if (afterId) {
      where.push('id > ?');
      args.push(afterId);
    }
    const size = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 500);
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    return (await reader.all(`SELECT ${COLUMNS} FROM audit_log ${clause} ORDER BY id LIMIT ${size}`, args)).map(fromDb);
  }

  function escapeLike(prefix) {
    return String(prefix).replace(/([\\%_])/g, '\\$1');
  }

  function parseBound(label, value) {
    if (value === undefined || value === null || value === '') return null;
    const textValue = String(value);
    const ms = Date.parse(textValue);
    if (!Number.isFinite(ms)) throw bad(`${label} must be an ISO-8601 date`);
    return new Date(ms).toISOString();
  }

  async function get(id, reader = store) {
    if (typeof id !== 'string' || id.length === 0) return null;
    const row = await reader.get(`SELECT ${COLUMNS} FROM audit_log WHERE id = ?`, [id]);
    return row === null ? null : fromDb(row);
  }

  async function listPage(
    { actorId, actorType, actionPrefix, targetPrefix, outcome, from, to, before, after, limit = 50 } = {},
    reader = store,
  ) {
    if (outcome !== undefined && outcome !== null && outcome !== '' && !OUTCOMES.includes(outcome)) {
      throw bad(`outcome must be one of ${OUTCOMES.join(', ')}`);
    }
    const fromAt = parseBound('from', from);
    const toAt = parseBound('to', to);
    const size = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), 200);
    const where = [];
    const args = [];
    if (actorId) {
      where.push('actor_id = ?');
      args.push(actorId);
    }
    if (actorType) {
      where.push('actor_type = ?');
      args.push(actorType);
    }
    if (actionPrefix) {
      where.push(`action LIKE ? ESCAPE '\\'`);
      args.push(`${escapeLike(actionPrefix)}%`);
    }
    if (targetPrefix) {
      where.push(`target LIKE ? ESCAPE '\\'`);
      args.push(`${escapeLike(targetPrefix)}%`);
    }
    if (outcome) {
      where.push('outcome = ?');
      args.push(outcome);
    }
    if (fromAt) {
      where.push('occurred_at >= ?');
      args.push(fromAt);
    }
    if (toAt) {
      where.push('occurred_at <= ?');
      args.push(toAt);
    }

    const goingOlder = Boolean(before);
    const goingNewer = Boolean(after) && !before;
    if (goingOlder || goingNewer) {
      const pivot = await reader.get(`SELECT id, occurred_at FROM audit_log WHERE id = ?`, [before || after]);
      if (pivot === null) throw bad('cursor does not match an audit entry');
      if (goingOlder) {
        where.push('(occurred_at < ? OR (occurred_at = ? AND id < ?))');
      } else {
        where.push('(occurred_at > ? OR (occurred_at = ? AND id > ?))');
      }
      args.push(pivot.occurred_at, pivot.occurred_at, pivot.id);
    }

    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const order = goingNewer ? 'ORDER BY occurred_at ASC, id ASC' : 'ORDER BY occurred_at DESC, id DESC';
    const rows = await reader.all(`SELECT ${COLUMNS} FROM audit_log ${clause} ${order} LIMIT ?`, [...args, size + 1]);
    const hasMore = rows.length > size;
    let page = rows.slice(0, size).map(fromDb);
    if (goingNewer) page = page.reverse();

    let next_before = null;
    let prev_after = null;
    if (page.length > 0) {
      if (goingNewer) {
        next_before = page[page.length - 1].id;
        prev_after = hasMore ? page[0].id : null;
      } else if (goingOlder) {
        next_before = hasMore ? page[page.length - 1].id : null;
        prev_after = page[0].id;
      } else {
        next_before = hasMore ? page[page.length - 1].id : null;
        prev_after = null;
      }
    }
    return { entries: page, next_before, prev_after };
  }

  // Removes entries older than the retention and records what was removed. Retention 0 keeps everything.
  async function prune() {
    if (retentionDays === 0) return { removed: 0 };
    const cutoff = new Date(clock().getTime() - retentionDays * 86_400_000).toISOString();
    return store.transaction(async (tx) => {
      const result = await tx.run('DELETE FROM audit_log WHERE occurred_at < ?', [cutoff]);
      if (result.changes > 0) {
        await record(tx, {
          actor: { type: 'system' },
          action: 'audit.prune',
          details: { removed: result.changes, cutoff },
        });
      }
      return { removed: result.changes };
    });
  }

  return {
    record,
    recordNow,
    recordBuffered,
    flush,
    list,
    listPage,
    get,
    prune,
    addSink(sink) {
      if (!sink || typeof sink.name !== 'string' || sink.name === '' || typeof sink.handle !== 'function') {
        throw new AuditError('audit_invalid', 'a sink needs a name and a handle function');
      }
      if (sinks.has(sink.name))
        throw new AuditError('audit_invalid', `a sink named ${sink.name} is already registered`);
      sinks.set(sink.name, sink);
      return () => sinks.delete(sink.name);
    },
    removeSink: (name) => sinks.delete(name),
    stats: () => ({ buffered: buffer.length, sinkFailures, sinks: sinks.size }),
    async close() {
      closed = true;
      await flush();
    },
  };
}
