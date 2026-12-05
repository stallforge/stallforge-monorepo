import { randomUUID } from 'node:crypto';
import { dropCandidate, promoteCandidate, putCandidate, sealConnection } from '../store/boot-connection.mjs';
import { flipBootRecord, readBootRecord } from '../store/boot-record.mjs';
import { combineDigests } from './checksum.mjs';
import { copyTable, planTables, resetSequences, sourceDigest } from './copy.mjs';
import { CutoverError } from './errors.mjs';
import {
  assertTargetEmpty,
  bootstrapMarker,
  dropTarget,
  markPending,
  promoteMarker,
  recordCreatedObjects,
} from './marker.mjs';

export { CutoverError };

const DRY_RUN_DONE = Symbol('dry-run-done');

/**
 * @param {{
 *   anchor: any,
 *   gate: any,
 *   keyring: any,
 *   openTarget: (connection: any, plugin?: string) => Promise<any>,
 *   activate?: ((info: any) => Promise<any>) | null,
 *   audit?: { recordNow: (entry: any) => Promise<unknown> } | null,
 *   onPoint?: (name: string, info?: any) => Promise<void> | void,
 *   drainMs?: number,
 *   chunkRows?: number,
 *   logger?: { warn?: Function, error?: Function } | null,
 *   newId?: () => string,
 * }} options
 */
export function createCutover({
  anchor,
  gate,
  keyring,
  openTarget,
  activate = null,
  audit = null,
  onPoint = async () => {},
  drainMs = 10_000,
  chunkRows = 500,
  logger = null,
  newId = randomUUID,
}) {
  let running = false;
  /** @type {{ state: string, step: string | null, migration_id: string | null, tables: Array<{ name: string, rows: number, copied: number }>, error: { code: string, message: string } | null }} */
  let status = { state: 'idle', step: null, migration_id: null, tables: [], error: null };
  const step = (/** @type {string} */ name) => {
    status = { ...status, step: name };
  };
  const note = (/** @type {string} */ action, /** @type {Record<string, unknown>} */ details) =>
    audit
      ?.recordNow({
        actor: { type: 'system', id: 'cutover' },
        action,
        target: 'database',
        outcome: action.endsWith('.failed') ? 'failure' : 'success',
        details,
      })
      .catch((error) => logger?.warn?.('cutover_audit_failed', { error }));

  /**
   * @param {{ connection: any, plugin: string, dryRun?: boolean }} input
   */
  async function run({ connection, plugin, dryRun = false }) {
    if (running) throw new CutoverError('busy', 'a cutover is already running');
    running = true;
    const started = Date.now();
    const migrationId = newId();
    status = { state: 'running', step: 'precheck', migration_id: migrationId, tables: [], error: null };
    /** @type {any} */
    let target = null;
    /** @type {(() => void) | null} */
    let release = null;
    /** @type {any} */
    let migrating = null;
    let flipped = false;
    /** @type {number | null} */
    let flippedGeneration = null;
    /** @type {string | null} */
    let flippedChecksum = null;
    /** @type {any} */
    let plan = null;
    await note('database.cutover.started', { migration_id: migrationId, dry_run: dryRun });
    const rollForward = async () => {
      if (target !== null) {
        await promoteMarker(target.ownerCall, { migrationId }).catch((error) => {
          if (error?.code !== 'precondition') throw error;
        });
      }
      anchor.retire();
    };
    const rollback = async () => {
      if (flipped) return rollForward();
      if (target !== null) {
        await dropTarget(target.ownerCall, {
          migrationId,
          onTableDropped: (n) => onPoint('rollback_table_dropped', { n }),
        });
      }
      await anchor.transaction(async (/** @type {any} */ tx) => {
        const now = await readBootRecord(tx);
        if (now?.state === 'migrating' && now.migrationId === migrationId) {
          await flipBootRecord(tx, { expectedGeneration: now.generation, state: 'active' });
        }
        await dropCandidate(tx, { migrationId });
      });
    };
    try {
      const record = await readBootRecord(anchor);
      if (record?.provider !== 'sqlite' || record.state !== 'active') {
        throw new CutoverError('not_ready', 'the system store is not an active SQLite store');
      }
      plan = await planTables(anchor);
      status = {
        ...status,
        tables: plan.tables.map((t) => ({ name: t.name, rows: t.rows, copied: 0 })),
      };
      await anchor.transaction((/** @type {any} */ tx) =>
        putCandidate(tx, {
          plugin,
          sealed: sealConnection({ keyring, descriptor: connection }),
          migrationId,
        }),
      );
      target = await openTarget(connection, plugin);
      step('prepare');
      try {
        await assertTargetEmpty(target.ownerCall);
      } catch (error) {
        const doomed = target;
        target = null;
        await doomed?.close?.().catch(() => {});
        throw error;
      }
      await bootstrapMarker(target.ownerCall, { migrationId });
      await target.migrate({ coreOnly: true });
      await recordCreatedObjects(target.ownerCall, { migrationId });
      await onPoint('schema_partial');
      await target.migrate({});
      await recordCreatedObjects(target.ownerCall, { migrationId });
      release = gate.hold('cutover');
      if (!dryRun) {
        migrating = await anchor.transaction((/** @type {any} */ tx) =>
          flipBootRecord(tx, { expectedGeneration: record.generation, state: 'migrating', migrationId }),
        );
      }
      await onPoint('gate_closed');
      step('drain');
      const remove = gate.addDrainable('cutover-probe', () => onPoint('draining'));
      const drained = await gate.drain({ timeoutMs: drainMs });
      remove();
      if (!drained.ok) {
        throw new CutoverError('drain_timeout', 'in-flight work did not finish before the timeout', drained);
      }
      step('copy');
      for (const table of plan.tables) {
        await copyTable({
          anchor,
          target,
          table,
          chunkRows,
          onChunk: async (_chunk, copied) => {
            const row = status.tables.find((t) => t.name === table.name);
            if (row) row.copied = copied;
            await onPoint('copy_chunk', { table: table.name, chunk: _chunk });
          },
        });
      }
      step('verify');
      const digests = new Map();
      for (const [index, table] of plan.tables.entries()) {
        const source = await sourceDigest(anchor, table);
        const copy = await target.digestOf(table);
        // Compare digests at verify time (not the plan-time row count): writers may add rows
        // between planning and the gate hold, and the copy reads whatever is present then.
        if (copy.count !== source.count || copy.hex() !== source.hex()) {
          throw new CutoverError('verify_failed', `table ${table.name} does not match its source`, {
            table: table.name,
          });
        }
        digests.set(table.name, source.hex());
        if (index === 0) await onPoint('verify_partial');
      }
      const checksum = combineDigests(digests);
      await resetSequences(target);
      await onPoint('verified');
      if (dryRun) throw DRY_RUN_DONE;
      if (migrating === null) throw new CutoverError('not_ready', 'cutover never entered migrating state');
      const generation = migrating.generation + 1;
      await markPending(target.ownerCall, { migrationId, generation, checksum });
      await anchor.transaction(async (/** @type {any} */ tx) => {
        await flipBootRecord(tx, {
          expectedGeneration: migrating.generation,
          state: 'active',
          provider: 'postgres',
          connectionRef: 'boot_connection:active',
          migrationId,
          sourceChecksum: checksum,
          targetChecksum: checksum,
        });
        await promoteCandidate(tx, { migrationId });
        await onPoint('swap_started');
      });
      // Flip is committed only after the transaction returns; set the flag here so
      // a commit failure never triggers roll-forward against an unflipped boot record.
      flipped = true;
      flippedGeneration = generation;
      flippedChecksum = checksum;
      await onPoint('flipped');
      await promoteMarker(target.ownerCall, { migrationId });
      anchor.retire();
      /** @type {Record<string, unknown>} */
      let after = { activated: true };
      try {
        if (activate !== null) after = await activate({ target, generation, migrationId, connection });
      } catch (error) {
        logger?.error?.('cutover_activation_failed', { error });
        // End the cutover hold, then keep a permanent non-exemptible restart hold.
        // Discard the restart release so finally cannot reopen writes.
        const endCutover = release;
        release = null;
        endCutover?.();
        gate.hold('restart_required', { exemptible: false });
        after = { activated: false, restart_required: true };
      }
      status = { ...status, state: 'done', step: 'done' };
      return {
        ok: true,
        dry_run: false,
        migration_id: migrationId,
        generation,
        source_checksum: checksum,
        tables: plan.tables.map(({ name, rows }) => ({ name, rows })),
        ...after,
        ms: Date.now() - started,
      };
    } catch (error) {
      if (error === DRY_RUN_DONE) {
        await rollback();
        status = { ...status, state: 'done', step: 'dry_run_done' };
        return {
          ok: true,
          dry_run: true,
          migration_id: migrationId,
          tables: status.tables.map(({ name, rows }) => ({ name, rows })),
          ms: Date.now() - started,
        };
      }
      if (flipped) {
        /** @type {unknown} */
        let rollFailed = null;
        try {
          await rollForward();
        } catch (rollError) {
          rollFailed = rollError;
          logger?.error?.('cutover_roll_forward_failed', { error: rollError });
        }
        if (rollFailed) {
          const failure = new CutoverError(
            'activation_failed',
            String(rollFailed instanceof Error ? rollFailed.message : rollFailed),
          );
          status = { ...status, state: 'failed', error: { code: failure.code, message: failure.message } };
          throw failure;
        }
        status = { ...status, state: 'done', step: 'done' };
        return {
          ok: true,
          dry_run: false,
          migration_id: migrationId,
          generation: flippedGeneration,
          source_checksum: flippedChecksum,
          tables: (plan?.tables ?? []).map(({ name, rows }) => ({ name, rows })),
          activated: false,
          restart_required: true,
          ms: Date.now() - started,
        };
      }
      const failure =
        error instanceof CutoverError
          ? error
          : new CutoverError('copy_failed', String(/** @type {any} */ (error)?.message ?? error));
      await rollback().catch((e) => logger?.error?.('cutover_rollback_failed', { error: e }));
      status = { ...status, state: 'failed', error: { code: failure.code, message: failure.message } };
      throw failure;
    } finally {
      release?.();
      // After a successful flip the live runtime store shares this plugin module's
      // pools; ownerStore.close() calls slot close → closeAll and would drop the
      // commerce connections. Keep the target open until process shutdown
      // (store.close). On failure, close so rollback/cleanup can DROP the target.
      if (!flipped) await target?.close?.().catch(() => {});
      running = false;
      await note(status.state === 'done' ? 'database.cutover.finished' : 'database.cutover.failed', {
        migration_id: migrationId,
        dry_run: dryRun,
        code: status.error?.code ?? null,
      });
    }
  }
  return { run, status: () => status, busy: () => running };
}
