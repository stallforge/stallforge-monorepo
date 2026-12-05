// Sealed database connection descriptors stored on the SQLite anchor for cutover.
import { decryptSecret, encryptSecret } from '../secrets/vault.mjs';
import { nowIso } from './normalize.mjs';

const SECRET_ID = 'boot.connection';

/**
 * @param {{ keyring: any, descriptor: unknown }} input
 */
export function sealConnection({ keyring, descriptor }) {
  const plaintext = JSON.stringify(descriptor);
  const keyId = keyring.activeId;
  return encryptSecret({ key: keyring.key(keyId), keyId, secretId: SECRET_ID, plaintext });
}

/**
 * @param {{ keyring: any, sealed: string }} input
 */
export function openConnection({ keyring, sealed }) {
  const text = decryptSecret({ keyring, secretId: SECRET_ID, sealed });
  return JSON.parse(text);
}

/**
 * @param {any} tx
 * @param {{ plugin: string, sealed: string, migrationId: string, clock?: () => Date }} input
 */
export async function putCandidate(tx, { plugin, sealed, migrationId, clock = () => new Date() }) {
  await tx.run(
    `INSERT INTO boot_connection (slot, plugin, sealed, migration_id, updated_at) VALUES ('candidate', ?, ?, ?, ?)
     ON CONFLICT(slot) DO UPDATE SET plugin = excluded.plugin, sealed = excluded.sealed, migration_id = excluded.migration_id, updated_at = excluded.updated_at`,
    [plugin, sealed, migrationId, nowIso(clock())],
  );
}

/**
 * @param {any} reader
 * @param {string} slot
 */
export async function readConnection(reader, slot) {
  const row = await reader.get('SELECT plugin, sealed, migration_id FROM boot_connection WHERE slot = ?', [slot]);
  if (row === null) return null;
  return { plugin: row.plugin, sealed: row.sealed, migrationId: row.migration_id };
}

/**
 * @param {any} tx
 * @param {{ migrationId?: string, clock?: () => Date }} input
 */
export async function promoteCandidate(tx, { migrationId, clock = () => new Date() }) {
  const candidate = await tx.get('SELECT plugin, sealed, migration_id FROM boot_connection WHERE slot = ?', [
    'candidate',
  ]);
  if (candidate === null) throw new Error('no candidate connection to promote');
  if (migrationId !== undefined && candidate.migration_id !== migrationId)
    throw new Error('candidate migration id does not match');
  await tx.run('DELETE FROM boot_connection WHERE slot = ?', ['active']);
  await tx.run(
    `INSERT INTO boot_connection (slot, plugin, sealed, migration_id, updated_at) VALUES ('active', ?, ?, ?, ?)`,
    [candidate.plugin, candidate.sealed, candidate.migration_id, nowIso(clock())],
  );
  await tx.run('DELETE FROM boot_connection WHERE slot = ?', ['candidate']);
}

/**
 * @param {any} tx
 * @param {{ migrationId?: string }} [input]
 */
export async function dropCandidate(tx, { migrationId } = {}) {
  if (migrationId === undefined) {
    await tx.run("DELETE FROM boot_connection WHERE slot = 'candidate'");
    return;
  }
  await tx.run("DELETE FROM boot_connection WHERE slot = 'candidate' AND migration_id = ?", [migrationId]);
}

/**
 * @param {any} tx
 * @param {{ plugin: string, sealed: string, clock?: () => Date }} input
 */
export async function replaceActive(tx, { plugin, sealed, clock = () => new Date() }) {
  await tx.run(
    `INSERT INTO boot_connection (slot, plugin, sealed, migration_id, updated_at) VALUES ('active', ?, ?, NULL, ?)
     ON CONFLICT(slot) DO UPDATE SET plugin = excluded.plugin, sealed = excluded.sealed, migration_id = NULL, updated_at = excluded.updated_at`,
    [plugin, sealed, nowIso(clock())],
  );
}
