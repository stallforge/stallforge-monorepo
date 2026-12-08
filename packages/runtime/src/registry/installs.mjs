// Rows that record what the runtime installed, from where, with which hashes.
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';

const COLUMNS = `id, plugin, version, source_kind, registry_id, index_version, bundle_sha256, manifest_sha256,
  reviewed, author_key_id, author_verified, dir, installed_by, installed_at, previous_version, previous_dir,
  revoked_at, revoke_critical, revoke_reason, detached_at`;

/**
 * @param {{ store: any, clock?: () => Date, newId?: () => string }} options
 */
export function createInstalls({ store, clock = () => new Date(), newId = defaultNewId }) {
  const get = (plugin, version, reader = store) =>
    reader.get(`SELECT ${COLUMNS} FROM plugin_installs WHERE plugin = ? AND version = ?`, [plugin, version]);

  const list = (reader = store) => reader.all(`SELECT ${COLUMNS} FROM plugin_installs ORDER BY plugin, version`);

  /** Latest non-detached install row for a plugin, or null. */
  const current = (plugin, reader = store) =>
    reader.get(
      `SELECT ${COLUMNS} FROM plugin_installs WHERE plugin = ? AND detached_at IS NULL ORDER BY installed_at DESC LIMIT 1`,
      [plugin],
    );

  /** Latest install row including detached ones. */
  const latest = (plugin, reader = store) =>
    reader.get(`SELECT ${COLUMNS} FROM plugin_installs WHERE plugin = ? ORDER BY installed_at DESC LIMIT 1`, [plugin]);

  /** @param {any} tx @param {object} row */
  async function record(tx, row) {
    const id = row.id ?? newId();
    await tx.run(
      `INSERT INTO plugin_installs (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        row.plugin,
        row.version,
        row.source_kind,
        row.registry_id ?? null,
        row.index_version ?? null,
        row.bundle_sha256 ?? null,
        row.manifest_sha256 ?? null,
        row.reviewed ? 1 : 0,
        row.author_key_id ?? null,
        row.author_verified ? 1 : 0,
        row.dir,
        row.installed_by ?? null,
        row.installed_at ?? nowIso(clock()),
        row.previous_version ?? null,
        row.previous_dir ?? null,
        row.revoked_at ?? null,
        row.revoke_critical == null ? null : row.revoke_critical ? 1 : 0,
        row.revoke_reason ?? null,
        row.detached_at ?? null,
      ],
    );
    return { id };
  }

  async function remove(tx, plugin, version) {
    await tx.run(`DELETE FROM plugin_installs WHERE plugin = ? AND version = ?`, [plugin, version]);
  }

  async function markDetached(tx, plugin, version, at = nowIso(clock())) {
    await tx.run(`UPDATE plugin_installs SET detached_at = ? WHERE plugin = ? AND version = ?`, [at, plugin, version]);
  }

  async function clearDetached(tx, plugin, version) {
    await tx.run(`UPDATE plugin_installs SET detached_at = NULL WHERE plugin = ? AND version = ?`, [plugin, version]);
  }

  async function markRevoked(tx, plugin, version, { critical = false, reason = null, at = nowIso(clock()) } = {}) {
    // revoked_at is set once; critical and reason may update when the index changes.
    await tx.run(
      `UPDATE plugin_installs
       SET revoked_at = COALESCE(revoked_at, ?), revoke_critical = ?, revoke_reason = ?
       WHERE plugin = ? AND version = ?`,
      [at, critical ? 1 : 0, reason, plugin, version],
    );
  }

  return { record, get, list, current, latest, remove, markDetached, clearDetached, markRevoked };
}
