// Finds checkout attempts that were paid but have no order, or whose payment session went quiet, and resolves them
// through completeAttempt, the same path the browser and provider events use. A run holds no state outside the data
// layer and takes no lock: every step of completeAttempt is guarded by the attempt row version, so two overlapping
// runs place at most one order, and a placed attempt is never listed, so it is never undone.
import { type CompleteInput, type CompleteResult, completeAttempt, loadAttempt, releaseHold } from './attempt.ts';
import { fail, type Row } from './transitions.ts';
import { type CheckoutSdk, codeOf, isRace, text } from './types.ts';

export type ReconcilePorts = {
  complete(sdk: CheckoutSdk, input: CompleteInput): Promise<CompleteResult>;
  release(sdk: CheckoutSdk, attempt: Row): Promise<void>;
};

export const reconcilePorts: ReconcilePorts = { complete: completeAttempt, release: releaseHold };

export type ReconcileSummary = {
  /** Rows looked at, including rows still inside the quiet time. */
  scanned: number;
  placed: number;
  failed: number;
  abandoned: number;
  /** Still waiting: the provider has not been paid yet, or an undo step is still failing. */
  open: number;
  errors: number;
};

const MAX_PER_RUN = 100;
const PAGE = 100;
const DEFAULT_AFTER_SECONDS = 120;
const SESSION_LIFETIME_MS = 30 * 60 * 1000;
const STATES = ['authorized', 'session_open'] as const;
/** Provider statuses of a session the shopper never finished paying. */
const UNPAID = new Set(['created', 'requires_action']);

async function quietMs(sdk: CheckoutSdk): Promise<number> {
  const value = await sdk.settings.get('reconcile_after_seconds');
  const seconds = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : DEFAULT_AFTER_SECONDS;
  return seconds * 1000;
}

function clockOf(input: { now?: unknown } | null): number {
  if (input === null || input.now === undefined || input.now === null) return Date.now();
  const parsed = typeof input.now === 'string' ? Date.parse(input.now) : Number.NaN;
  if (Number.isNaN(parsed)) throw fail('bad_input', 'now must be an ISO date string');
  return parsed;
}

const ageOf = (row: Row, column: string, now: number): number => {
  const at = Date.parse(text(row, column));
  return Number.isNaN(at) ? 0 : now - at;
};

/** One pass. `input.now` is for the service (tests and operators); the job passes null and the wall clock is used. */
export async function reconcileCheckouts(
  sdk: CheckoutSdk,
  input: { now?: unknown } | null,
  ports: ReconcilePorts = reconcilePorts,
): Promise<ReconcileSummary> {
  const now = clockOf(input);
  const quiet = await quietMs(sdk);
  const summary: ReconcileSummary = { scanned: 0, placed: 0, failed: 0, abandoned: 0, open: 0, errors: 0 };
  let handled = 0;
  for (const state of STATES) {
    let cursor: string | null = null;
    do {
      const page = await sdk.data.list({ table: 'checkout_attempts', where: { state }, limit: PAGE, cursor });
      for (const row of page.items) {
        if (handled >= MAX_PER_RUN) return summary;
        summary.scanned += 1;
        if (ageOf(row, 'updated_at', now) < quiet) continue;
        handled += 1;
        await resolveOne(sdk, ports, row, now, summary);
      }
      cursor = page.next_cursor;
    } while (cursor !== null);
  }
  return summary;
}

async function resolveOne(
  sdk: CheckoutSdk,
  ports: ReconcilePorts,
  row: Row,
  now: number,
  summary: ReconcileSummary,
): Promise<void> {
  const attemptId = text(row, 'attempt_id');
  try {
    const result = await ports.complete(sdk, { attempt_id: attemptId, source: 'reconcile' });
    if (result.state === 'placed') summary.placed += 1;
    else if (result.state === 'failed' && result.undone) summary.failed += 1;
    else if (result.state === 'failed') summary.open += 1;
    else if (
      UNPAID.has(result.status) &&
      ageOf(row, 'created_at', now) > SESSION_LIFETIME_MS &&
      (await abandon(sdk, ports, attemptId))
    ) {
      summary.abandoned += 1;
    } else summary.open += 1;
  } catch (error) {
    // One bad attempt must not stop the run; the next run tries it again.
    summary.errors += 1;
    await sdk.audit.record({ action: 'orders.reconcile_failed', target: attemptId, details: { code: codeOf(error) } });
  }
}

/** session_open to abandoned, only while the row is still session_open; the hold is given back afterwards. */
async function abandon(sdk: CheckoutSdk, ports: ReconcilePorts, attemptId: string): Promise<boolean> {
  const row = await loadAttempt(sdk, attemptId);
  if (text(row, 'state') !== 'session_open') return false;
  let moved: Row;
  try {
    moved = await sdk.data.update({
      table: 'checkout_attempts',
      id: row.id,
      patch: { state: 'abandoned' },
      expected_version: row.version,
    });
  } catch (error) {
    if (isRace(error)) return false;
    throw error;
  }
  // A failed release leaves a hold that expires on its own.
  await ports.release(sdk, moved);
  return true;
}
