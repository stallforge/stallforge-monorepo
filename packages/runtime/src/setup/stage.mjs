// The stage of the instance. It is derived from the data: no active superuser means setup. The stored record mirrors it.
import { KernelError } from '../kernel/errors.mjs';
import { SUPERUSER_ROLE, scopeKeyOf } from '../rbac/policy.mjs';
import { nowIso } from '../store/normalize.mjs';

const RECORD = 'instance';

export async function hasActiveSuperuser(reader) {
  const row = await reader.get(
    `SELECT COUNT(*) AS n FROM assignments asg
     JOIN roles r ON r.id = asg.role_id JOIN actors a ON a.id = asg.actor_id
     WHERE r.name = ? AND r.is_system = 1 AND asg.scope_key = ? AND a.status = 'active'`,
    [SUPERUSER_ROLE, scopeKeyOf(null, null)],
  );
  return Number(row?.n ?? 0) > 0;
}

export const deriveStage = async (reader) => ((await hasActiveSuperuser(reader)) ? 'system' : 'setup');

export const readStageRecord = async (reader) =>
  (await reader.get('SELECT stage, updated_at FROM instance_stage WHERE id = ?', [RECORD])) ?? null;

export async function writeStageRecord(tx, stage, now = new Date()) {
  const row = await readStageRecord(tx);
  if (row === null)
    await tx.run('INSERT INTO instance_stage (id, stage, updated_at) VALUES (?, ?, ?)', [RECORD, stage, nowIso(now)]);
  else if (row.stage !== stage)
    await tx.run('UPDATE instance_stage SET stage = ?, updated_at = ? WHERE id = ?', [stage, nowIso(now), RECORD]);
}

export function createStageState({ store, clock = () => new Date() }) {
  let current = 'setup';
  return {
    current: () => current,
    async refresh() {
      const row = await readStageRecord(store);
      if (row?.stage === 'commerce') {
        if (store.kind === 'postgres') {
          current = 'commerce';
          return current;
        }
        throw new KernelError(
          'stage_unsupported',
          'The stored stage is "commerce"; this build serves only the setup and system stages.',
        );
      }
      const derived = await deriveStage(store);
      await store.transaction(async (tx) => {
        await writeStageRecord(tx, derived, clock());
      });
      current = derived;
      return derived;
    },
    // Call inside the transaction that creates the first superuser. The new stage becomes visible only after COMMIT.
    async moveTo(tx, stage) {
      await writeStageRecord(tx, stage, clock());
      tx.afterCommit(() => {
        current = stage;
      });
    },
  };
}
