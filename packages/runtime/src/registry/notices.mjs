// Idempotent open/close store for registry and plugin notices the admin banner reads.
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';

const COLUMNS = `id, kind, severity, plugin, version, code, message, created_at, resolved_at`;

/**
 * @param {{ store: any, clock?: () => Date, newId?: () => string }} options
 */
export function createNotices({ store, clock = () => new Date(), newId = defaultNewId }) {
  /**
   * Open a notice. Idempotent on (kind, plugin, version, code).
   * Reopens a previously resolved row without inserting a second one.
   * @returns {Promise<{ created: boolean, reopened: boolean, id: string }>}
   */
  async function open({ kind, severity, plugin, version, code, message }) {
    const at = nowIso(clock());
    return store.transaction(async (tx) => {
      const existing = await tx.get(
        `SELECT ${COLUMNS} FROM registry_notices WHERE kind = ? AND plugin = ? AND version = ? AND code = ?`,
        [kind, plugin, version, code],
      );
      if (existing && existing.resolved_at == null) {
        await tx.run(`UPDATE registry_notices SET severity = ?, message = ? WHERE id = ?`, [
          severity,
          message,
          existing.id,
        ]);
        return { created: false, reopened: false, id: existing.id };
      }
      if (existing && existing.resolved_at != null) {
        await tx.run(
          `UPDATE registry_notices SET resolved_at = NULL, severity = ?, message = ?, created_at = ? WHERE id = ?`,
          [severity, message, at, existing.id],
        );
        return { created: true, reopened: true, id: existing.id };
      }
      const id = newId();
      await tx.run(`INSERT INTO registry_notices (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        id,
        kind,
        severity,
        plugin,
        version,
        code,
        message,
        at,
        null,
      ]);
      return { created: true, reopened: false, id };
    });
  }

  /** Close matching open notices. Returns how many were closed. */
  async function close({ kind, plugin, version, code }) {
    const at = nowIso(clock());
    const result = await store.run(
      `UPDATE registry_notices SET resolved_at = ? WHERE kind = ? AND plugin = ? AND version = ? AND code = ? AND resolved_at IS NULL`,
      [at, kind, plugin, version, code],
    );
    return { closed: result?.changes ?? 0 };
  }

  /** Close every open notice for a kind+plugin+version (any code). */
  async function closeKind({ kind, plugin, version }) {
    const at = nowIso(clock());
    const result = await store.run(
      `UPDATE registry_notices SET resolved_at = ? WHERE kind = ? AND plugin = ? AND version = ? AND resolved_at IS NULL`,
      [at, kind, plugin, version],
    );
    return { closed: result?.changes ?? 0 };
  }

  /** Active (open) notices, newest first, at most 200. */
  async function active({ limit = 200 } = {}) {
    const rows = await store.all(
      `SELECT ${COLUMNS} FROM registry_notices WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT ?`,
      [limit],
    );
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      severity: row.severity,
      plugin: row.plugin,
      version: row.version,
      code: row.code,
      message: row.message,
      created_at: row.created_at,
    }));
  }

  return { open, close, closeKind, active };
}
