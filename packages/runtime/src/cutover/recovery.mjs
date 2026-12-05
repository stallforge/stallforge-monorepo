import { dropCandidate, openConnection, readConnection } from '../store/boot-connection.mjs';
import { flipBootRecord, readBootRecord } from '../store/boot-record.mjs';
import { CutoverError } from './errors.mjs';
import { dropTarget, promoteMarker, readMarker } from './marker.mjs';

/**
 * @param {{
 *   anchor: any,
 *   keyring: any,
 *   openTarget: (connection: any, plugin?: string) => Promise<any>,
 *   logger?: { warn?: Function } | null,
 *   onPoint?: (name: string, info?: any) => Promise<void> | void,
 * }} options
 */
export async function recoverCutover({ anchor, keyring, openTarget, logger = null, onPoint = async () => {} }) {
  const record = await readBootRecord(anchor);
  if (record === null) return { action: 'none', authoritative: null };
  /**
   * @param {any} row
   * @param {(target: any) => Promise<any>} fn
   */
  const withTarget = async (row, fn) => {
    const target = await openTarget(openConnection({ keyring, sealed: row.sealed }), row.plugin);
    try {
      return await fn(target);
    } finally {
      await target.close();
    }
  };
  const candidate = await readConnection(anchor, 'candidate');
  if (record.provider === 'sqlite' && (record.state === 'migrating' || candidate !== null)) {
    let cleaned = true;
    if (candidate !== null) {
      try {
        await withTarget(candidate, (t) =>
          dropTarget(t.ownerCall, {
            migrationId: candidate.migrationId,
            onTableDropped: (n) => onPoint('rollback_table_dropped', { n }),
          }),
        );
      } catch (error) {
        cleaned = false;
        logger?.warn?.('cutover_cleanup_pending', { error });
      }
    }
    await anchor.transaction(async (/** @type {any} */ tx) => {
      const current = await readBootRecord(tx);
      if (current?.state === 'migrating') {
        await flipBootRecord(tx, { expectedGeneration: current.generation, state: 'active' });
      }
      if (cleaned && candidate !== null) await dropCandidate(tx, { migrationId: candidate.migrationId });
    });
    return { action: cleaned ? 'rolled_back' : 'cleanup_deferred', authoritative: 'sqlite' };
  }
  if (record.provider === 'postgres' && record.state === 'active') {
    const row = await readConnection(anchor, 'active');
    if (row === null) throw new CutoverError('target_unavailable', 'the active database cannot be reached');
    const action = await withTarget(row, async (t) => {
      let marker;
      try {
        marker = await readMarker(t.ownerCall, record.migrationId ?? undefined);
      } catch {
        return 'unknown';
      }
      if (marker?.state !== 'pending') return 'none';
      if (Number(marker.generation) !== record.generation) {
        throw new CutoverError('generation_mismatch', 'the marker and the boot record disagree');
      }
      await promoteMarker(t.ownerCall, { migrationId: /** @type {string} */ (record.migrationId) });
      return 'rolled_forward';
    }).catch((error) => {
      throw error instanceof CutoverError
        ? error
        : new CutoverError('target_unavailable', 'the active database cannot be reached');
    });
    if (action === 'unknown') {
      logger?.warn?.('cutover_marker_unreadable', {});
      return { action: 'unknown', authoritative: 'postgres' };
    }
    anchor.retire();
    return { action, authoritative: 'postgres' };
  }
  return { action: 'none', authoritative: record.provider };
}
