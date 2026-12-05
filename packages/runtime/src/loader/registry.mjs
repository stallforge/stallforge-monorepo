// Registry rows (state of each listed plugin), approvals of capability sets and the capabilities hash.
import crypto from 'node:crypto';
import { newId, nowIso } from '../store/normalize.mjs';

export const STATES = Object.freeze(['installed', 'awaiting_approval', 'active', 'refused', 'deactivated', 'dormant']);
const AUDIT_ACTION = {
  installed: 'plugin.register',
  active: 'plugin.activate',
  refused: 'plugin.refuse',
  deactivated: 'plugin.deactivate',
  dormant: 'plugin.dormant',
  awaiting_approval: 'plugin.await_approval',
};
const COLUMNS =
  'name, version, plugin_type, trust, source, dir, required, state, reason_code, reason, bundle_sha256, manifest_sha256, capabilities_hash, updated_at';
const APPROVAL_COLUMNS = 'id, plugin, version, capabilities_hash, capabilities, approved_by, approved_at, suite_passed';

const capabilityBody = (manifest) => ({
  capabilities: [...(manifest.capabilities ?? [])].sort(),
  network_domains: [...(manifest.network?.domains ?? [])].sort(),
});

/** A changed capability list or a changed domain list changes the hash, so it needs a new approval. */
export const capabilitiesHash = (manifest) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify(capabilityBody(manifest)))
    .digest('hex');

export function createPluginRegistry({ store, audit, clock = () => new Date() }) {
  const stamp = () => nowIso(clock());
  const get = (name, reader = store) => reader.get(`SELECT ${COLUMNS} FROM plugin_registry WHERE name = ?`, [name]);
  const list = (reader = store) => reader.all(`SELECT ${COLUMNS} FROM plugin_registry ORDER BY name`);

  /** Writes the row; an entry in the audit log is written in the same transaction when the state, reason or version changed. */
  async function save(record) {
    const values = [
      record.version ?? null,
      record.type ?? null,
      record.trust ?? null,
      record.source,
      record.dir,
      record.required ? 1 : 0,
      record.state,
      record.reasonCode ?? null,
      record.reason ?? null,
      record.bundleSha256 ?? null,
      record.manifestSha256 ?? null,
      record.capabilitiesHash ?? null,
      stamp(),
    ];
    return store.transaction(async (tx) => {
      const before = await get(record.name, tx);
      if (before === null)
        await tx.run(`INSERT INTO plugin_registry (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          record.name,
          ...values,
        ]);
      else {
        await tx.run(
          'UPDATE plugin_registry SET version = ?, plugin_type = ?, trust = ?, source = ?, dir = ?, required = ?, state = ?, reason_code = ?, reason = ?, bundle_sha256 = ?, manifest_sha256 = ?, capabilities_hash = ?, updated_at = ? WHERE name = ?',
          [...values, record.name],
        );
      }
      const changed =
        before === null ||
        before.state !== record.state ||
        before.reason_code !== (record.reasonCode ?? null) ||
        before.version !== (record.version ?? null);
      if (changed) {
        await audit.record(tx, {
          actor: record.actor ?? { type: 'system' },
          action: AUDIT_ACTION[record.state],
          target: `plugin:${record.name}`,
          outcome: record.state === 'refused' ? 'failure' : 'success',
          details: {
            name: record.name,
            version: record.version ?? null,
            state: record.state,
            reason: record.reasonCode ?? null,
            plugin_type: record.type ?? null,
          },
        });
      }
      return changed;
    });
  }

  const approvalFor = (name, version, hash, reader = store) =>
    reader.get(
      `SELECT ${APPROVAL_COLUMNS} FROM plugin_approvals WHERE plugin = ? AND version = ? AND capabilities_hash = ?`,
      [name, version, hash],
    );

  /** Idempotent. A later call with suitePassed true marks an existing approval; it never clears the mark. */
  /** @param {any} tx @param {{ manifest: any, approvedBy: string, actor?: any, suitePassed?: boolean, requestId?: any }} input */
  async function recordApproval(tx, { manifest, approvedBy, actor, suitePassed = false, requestId }) {
    const hash = capabilitiesHash(manifest);
    const existing = await approvalFor(manifest.name, manifest.version, hash, tx);
    if (existing !== null) {
      if (suitePassed && existing.suite_passed === 0)
        await tx.run('UPDATE plugin_approvals SET suite_passed = 1 WHERE id = ?', [existing.id]);
      return { id: existing.id, created: false, capabilitiesHash: hash };
    }
    const id = newId();
    const body = capabilityBody(manifest);
    await tx.run(`INSERT INTO plugin_approvals (${APPROVAL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
      id,
      manifest.name,
      manifest.version,
      hash,
      JSON.stringify(body),
      approvedBy,
      stamp(),
      suitePassed ? 1 : 0,
    ]);
    await audit.record(tx, {
      actor: actor ?? { type: 'system' },
      action: 'plugin.approve',
      target: `plugin:${manifest.name}`,
      details: {
        name: manifest.name,
        version: manifest.version,
        capabilities: body.capabilities,
        network_domains: body.network_domains,
        approved_by: approvedBy,
      },
      requestId,
    });
    return { id, created: true, capabilitiesHash: hash };
  }

  return { get, list, save, approvalFor, recordApproval };
}
