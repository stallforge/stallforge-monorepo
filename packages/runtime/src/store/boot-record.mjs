// The boot record: one row that says which database is active. It changes only by compare-and-set on the generation,
// inside the transaction the caller already holds, so the flip commits or rolls back together with the work around it.
import { StoreError } from './errors.mjs';
import { nowIso } from './normalize.mjs';

const STATES = ['active', 'migrating', 'retired'];
const TRANSITIONS = { active: ['migrating', 'retired'], migrating: ['active', 'retired'], retired: [] };
const COLUMNS =
  'provider, connection_ref, generation, state, migration_id, source_checksum, target_checksum, updated_at';

// reader is the store or a transaction handle.
export async function readBootRecord(reader) {
  const row = await reader.get(`SELECT ${COLUMNS} FROM boot_record WHERE id = 1`);
  if (row === null) return null;
  return {
    provider: row.provider,
    connectionRef: row.connection_ref,
    generation: Number(row.generation),
    state: row.state,
    migrationId: row.migration_id,
    sourceChecksum: row.source_checksum,
    targetChecksum: row.target_checksum,
    updatedAt: row.updated_at,
  };
}

// Creates the record when there is none (generation 1, state active); returns the existing one otherwise.
export async function initBootRecord(tx, { provider, connectionRef, now = nowIso }) {
  const existing = await readBootRecord(tx);
  if (existing !== null) return existing;
  if (typeof provider !== 'string' || provider === '' || typeof connectionRef !== 'string' || connectionRef === '') {
    throw new StoreError('boot_record_invalid', 'provider and connectionRef are required to create the boot record');
  }
  await tx.run(`INSERT INTO boot_record (id, ${COLUMNS}) VALUES (1, ?, ?, 1, 'active', NULL, NULL, NULL, ?)`, [
    provider,
    connectionRef,
    now(),
  ]);
  return readBootRecord(tx);
}

export async function flipBootRecord(
  tx,
  { expectedGeneration, state, provider, connectionRef, migrationId, sourceChecksum, targetChecksum, now = nowIso },
) {
  const current = await readBootRecord(tx);
  if (current === null) throw new StoreError('boot_record_invalid', 'there is no boot record to change');
  if (!STATES.includes(state)) throw new StoreError('boot_record_invalid', `state must be one of ${STATES.join(', ')}`);
  if (current.generation !== expectedGeneration) {
    throw new StoreError(
      'boot_record_conflict',
      `the boot record is at generation ${current.generation}, not ${expectedGeneration}; another instance changed it`,
    );
  }
  if (!TRANSITIONS[current.state].includes(state)) {
    throw new StoreError('boot_record_invalid', `the state cannot change from ${current.state} to ${state}`);
  }
  const result = await tx.run(
    `UPDATE boot_record SET provider = ?, connection_ref = ?, generation = generation + 1, state = ?, migration_id = ?, source_checksum = ?, target_checksum = ?, updated_at = ? WHERE id = 1 AND generation = ?`,
    [
      provider ?? current.provider,
      connectionRef ?? current.connectionRef,
      state,
      migrationId ?? null,
      sourceChecksum ?? null,
      targetChecksum ?? null,
      now(),
      expectedGeneration,
    ],
  );
  if (result.changes !== 1) {
    throw new StoreError('boot_record_conflict', 'the boot record changed while it was being updated');
  }
  return readBootRecord(tx);
}
