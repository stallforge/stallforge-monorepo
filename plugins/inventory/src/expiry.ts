import type { Sdk } from '#sdk';
import { settleHold } from './allocate.ts';

export const DEFAULT_SWEEP_LIMIT = 100;

/**
 * Releases held reservations whose expiry is before `now`. Safe to run twice and while a commit runs:
 * every release is guarded on the reservation version, and a reservation that is no longer held is skipped.
 * The limit counts reservation rows; a started attempt is released whole, so a run can pass it by up to 15.
 */
export async function expireHolds(
  sdk: Sdk,
  now: Date,
  limit: number = DEFAULT_SWEEP_LIMIT,
): Promise<{ released: number; attempts: number }> {
  const bounded = Math.min(Math.max(Math.trunc(limit), 1), DEFAULT_SWEEP_LIMIT);
  const page = await sdk.data.list({
    table: 'reservations',
    where: { state: 'held', expires_at: { lt: now.toISOString() } },
    limit: bounded,
  });
  const attempts = [
    ...new Set(
      page.items.map((row) => {
        const attempt = row.attempt_id;
        if (typeof attempt !== 'string') throw new Error('reservation without an attempt id');
        return attempt;
      }),
    ),
  ];
  let released = 0;
  for (const attemptId of attempts) {
    const settled = await settleHold(sdk, attemptId, 'released', { expiredBefore: now.getTime() });
    released += settled.changed;
  }
  return { released, attempts: attempts.length };
}
