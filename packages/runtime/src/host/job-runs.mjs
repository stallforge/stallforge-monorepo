// Persisted history for scheduled job attempts. Writes never throw into the job runner.
import { REDACTED, redact } from '../log/redact.mjs';
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { normalizeScope, PLATFORM_SCOPE } from '../tenancy/scope.mjs';

const KEEP_PER_JOB = 50;
const MESSAGE_MAX = 300;

const UPSERT = `INSERT INTO job_runs (
  id, tenant_id, store_id, plugin, job_id, started_at, finished_at, status, attempt, code, message
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  finished_at = excluded.finished_at,
  status = excluded.status,
  attempt = excluded.attempt,
  code = excluded.code,
  message = excluded.message`;

/**
 * Redact a free-form job error message the way audit details are scrubbed, then cut to 300 characters.
 * @param {unknown} raw
 */
export function redactJobMessage(raw) {
  if (raw === null || raw === undefined) return null;
  let text = String(raw);
  text = text.replace(/\b(Bearer|Basic)\s+\S+/gi, REDACTED);
  text = text.replace(/\b([A-Za-z_][A-Za-z0-9_-]*)=([^\s&]+)/g, (full, key, _value) => {
    if (/secret|token|password|passwd|authorization|credential|api[-_]?key|master[-_]?key/i.test(key)) {
      return `${key}=${REDACTED}`;
    }
    return full;
  });
  const walked = redact(text);
  text = typeof walked === 'string' ? walked : String(walked ?? '');
  if (text.length > MESSAGE_MAX) text = text.slice(0, MESSAGE_MAX);
  return text;
}

function toPublic(row) {
  return {
    id: row.id,
    plugin: row.plugin,
    job: row.job_id,
    started_at: row.started_at,
    finished_at: row.finished_at,
    status: row.status,
    attempt: Number(row.attempt),
    code: row.code,
    message: row.message,
  };
}

/**
 * @param {{
 *   store: any,
 *   clock?: () => Date,
 *   newId?: () => string,
 *   scope?: () => { tenant?: string | null, store?: string | null },
 *   log?: { warn?: Function },
 * }} options
 */
export function createJobRuns({
  store,
  clock = () => new Date(),
  newId = defaultNewId,
  scope = () => PLATFORM_SCOPE,
  log = { warn() {} },
}) {
  function where() {
    const normal = normalizeScope(scope());
    return { tenant: normal.tenant, store: normal.store };
  }

  async function record(run) {
    try {
      const id = run.id ?? newId();
      const at = where();
      const startedAt = run.startedAt ?? nowIso(clock());
      const finishedAt = run.finishedAt ?? null;
      const message = run.message === undefined || run.message === null ? null : redactJobMessage(run.message);
      await store.run(UPSERT, [
        id,
        at.tenant,
        at.store,
        run.plugin,
        run.job,
        startedAt,
        finishedAt,
        run.status,
        run.attempt,
        run.code ?? null,
        message,
      ]);
      return id;
    } catch (error) {
      log.warn?.('job_run_not_recorded', {
        plugin: run?.plugin,
        job: run?.job,
        code: /** @type {{ code?: string }} */ (error)?.code ?? 'failed',
      });
      return null;
    }
  }

  async function last(plugin, jobId) {
    const at = where();
    const row = await store.get(
      `SELECT id, plugin, job_id, started_at, finished_at, status, attempt, code, message
         FROM job_runs
        WHERE tenant_id = ? AND store_id = ? AND plugin = ? AND job_id = ?
        ORDER BY started_at DESC, id DESC
        LIMIT 1`,
      [at.tenant, at.store, plugin, jobId],
    );
    return row === null ? null : toPublic(row);
  }

  async function history(plugin, jobId, { limit = 50, before = null } = {}) {
    const at = where();
    const capped = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const params = [at.tenant, at.store, plugin, jobId];
    let sql = `SELECT id, plugin, job_id, started_at, finished_at, status, attempt, code, message
                 FROM job_runs
                WHERE tenant_id = ? AND store_id = ? AND plugin = ? AND job_id = ?`;
    if (before !== null && before !== undefined && before !== '') {
      const pivot = await store.get(
        `SELECT started_at, id FROM job_runs WHERE id = ? AND tenant_id = ? AND store_id = ?`,
        [before, at.tenant, at.store],
      );
      if (pivot !== null) {
        sql += ` AND (started_at < ? OR (started_at = ? AND id < ?))`;
        params.push(pivot.started_at, pivot.started_at, pivot.id);
      }
    }
    sql += ` ORDER BY started_at DESC, id DESC LIMIT ?`;
    params.push(capped + 1);
    const rows = await store.all(sql, params);
    const page = rows.slice(0, capped).map(toPublic);
    const nextBefore = rows.length > capped ? (page[page.length - 1]?.id ?? null) : null;
    return { runs: page, next_before: nextBefore };
  }

  async function prune() {
    const at = where();
    return store.transaction(async (tx) => {
      const groups = await tx.all(
        `SELECT plugin, job_id FROM job_runs
          WHERE tenant_id = ? AND store_id = ?
          GROUP BY plugin, job_id`,
        [at.tenant, at.store],
      );
      let removed = 0;
      for (const group of groups) {
        const keep = await tx.all(
          `SELECT id FROM job_runs
            WHERE tenant_id = ? AND store_id = ? AND plugin = ? AND job_id = ?
            ORDER BY started_at DESC, id DESC
            LIMIT ?`,
          [at.tenant, at.store, group.plugin, group.job_id, KEEP_PER_JOB],
        );
        if (keep.length === 0) continue;
        const ids = keep.map((row) => row.id);
        const placeholders = ids.map(() => '?').join(', ');
        const done = await tx.run(
          `DELETE FROM job_runs
            WHERE tenant_id = ? AND store_id = ? AND plugin = ? AND job_id = ?
              AND id NOT IN (${placeholders})`,
          [at.tenant, at.store, group.plugin, group.job_id, ...ids],
        );
        removed += done.changes;
      }
      return removed;
    });
  }

  return { record, last, history, prune };
}
