import { nowIso } from '../store/normalize.mjs';
import { advisoryKey } from './lock.mjs';

const KEEP_MS = 7 * 86_400_000;
const tickOf = (schedule, dueAt) =>
  schedule.every_ms !== undefined
    ? String(Math.floor(dueAt / schedule.every_ms))
    : new Date(Math.round(dueAt / 60_000) * 60_000).toISOString();

/** @param {{ store: any, runnerId: string, clock?: () => Date, log?: { warn: Function } }} options */
export function createJobTicks({ store, runnerId, clock = () => new Date(), log = { warn() {} } }) {
  async function claim({ job, schedule, dueAt }) {
    if (store.kind !== 'postgres') return true;
    const tick = tickOf(schedule, dueAt);
    try {
      return await store.transaction(async (tx) => {
        await tx.get('SELECT pg_advisory_xact_lock(CAST(? AS BIGINT)) AS locked', [
          advisoryKey(`jobtick:${job}:${tick}`),
        ]);
        const seen = await tx.get('SELECT 1 AS one FROM job_ticks WHERE job_key = ? AND tick = ?', [job, tick]);
        if (seen !== null) return false;
        await tx.run('INSERT INTO job_ticks (job_key, tick, ran_at, runner) VALUES (?, ?, ?, ?)', [
          job,
          tick,
          nowIso(clock()),
          runnerId,
        ]);
        return true;
      });
    } catch (error) {
      const code = /** @type {{ code?: string }} */ (error)?.code;
      if (code !== 'store_unique') log.warn('job_tick_failed', { code: code ?? 'failed' });
      return false;
    }
  }
  async function prune() {
    if (store.kind !== 'postgres') return 0;
    const done = await store.run('DELETE FROM job_ticks WHERE ran_at < ?', [
      nowIso(new Date(clock().getTime() - KEEP_MS)),
    ]);
    return done.changes;
  }
  return { claim, prune };
}
