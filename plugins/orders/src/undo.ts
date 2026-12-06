// Automatic payment undo: void when the provider supports it, otherwise capture the authorized payment and refund
// it. Each step is one ledger row claimed atomically under a unique op_key before the provider call, so only the
// claimant calls the provider while other live callers wait for the step to settle. A failed step is a failed row
// plus `payment.undo_failed` left for the reconciliation job; reconciliation also recovers a step left pending by a
// crash by checking `getStatus` before calling the provider with the step's stable key.
// Never stores or announces tokens, provider payloads or signatures.
import type { Plain } from '#sdk';
import type { OrdersSdk, Row } from './transitions.ts';
import { codeOf, isRace, record, str, text } from './types.ts';

export type UndoInput = {
  attempt_id: string;
  tender: number;
  provider: string;
  session_id: string;
  /** The amount the shopper was meant to pay; recorded on the ledger rows. */
  amount: string;
  /** Idempotency key for the whole undo, `<attempt>:<tender>`. */
  key: string;
  /** The payment status the caller already knows. A captured payment cannot be voided, so the void is skipped. */
  status?: string | null;
  /** True on the reconciliation path, which recovers a step left pending by a crashed caller. */
  recover?: boolean;
  /** Maximum milliseconds a non-claimant waits for an in-progress step to settle (default 2000). */
  wait_ms?: number;
};

export type UndoStep = 'void' | 'status' | 'capture' | 'refund';
export type UndoOutcome = {
  outcome: 'voided' | 'refunded' | 'failed' | 'in_progress';
  step: UndoStep | null;
};

type StepStatus = 'succeeded' | 'not_supported' | 'failed';
type StepResult = StepStatus | 'in_progress';

const DEFAULT_WAIT_MS = 2_000;
const POLL_MS = 15;

export const stepKey = (step: 'void' | 'capture' | 'refund', key: string): string => `undo-${step}:${key}`;

const callPayment = (sdk: OrdersSdk, provider: string, handler: string, input: Record<string, Plain>) =>
  sdk.slots.call({ slot: 'payment', provider, handler, input });

const readStatus = async (sdk: OrdersSdk, provider: string, sessionId: string): Promise<Record<string, Plain>> =>
  record(await callPayment(sdk, provider, 'getStatus', { session_id: sessionId }), 'payment getStatus');

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function announce(sdk: OrdersSdk, input: UndoInput, step: UndoStep, code: string): Promise<void> {
  await sdk.events.emit('payment.undo_failed', {
    attempt_id: input.attempt_id,
    tender: input.tender,
    provider: input.provider,
    step,
    code,
  });
}

async function insertStepIfAbsent(
  sdk: OrdersSdk,
  row: Record<string, Plain>,
): Promise<{ inserted: boolean; row: Row }> {
  for (let tries = 0; tries < 3; tries += 1) {
    try {
      return await sdk.data.insert_if_absent({ table: 'payments', key: ['op_key'], row });
    } catch (error) {
      if (!isRace(error)) throw error;
    }
  }
  throw Object.assign(new Error('the undo step claim kept conflicting'), { code: 'conflict' });
}

async function waitForStep(sdk: OrdersSdk, rowId: string, waitMs = DEFAULT_WAIT_MS): Promise<StepResult> {
  await Promise.resolve();
  const initial = text(await sdk.data.get({ table: 'payments', id: rowId }), 'status');
  if (initial === 'succeeded' || initial === 'not_supported' || initial === 'failed') return initial;
  if (waitMs <= 0) return 'in_progress';
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await pause(Math.min(POLL_MS, Math.max(1, deadline - Date.now())));
    const stored = text(await sdk.data.get({ table: 'payments', id: rowId }), 'status');
    if (stored === 'succeeded' || stored === 'not_supported' || stored === 'failed') return stored;
  }
  return 'in_progress';
}

/**
 * Writes the step's result and answers the result that stands. When another recovery or retry already wrote a final
 * result, that result stands; a pending or failed row is updated under its version precondition.
 */
async function settle(sdk: OrdersSdk, row: Row, status: StepStatus, code: string | null): Promise<StepStatus> {
  let current = row;
  for (let tries = 0; tries < 3; tries += 1) {
    try {
      await sdk.data.update({
        table: 'payments',
        id: current.id,
        patch: { status, error_code: code },
        expected_version: current.version,
      });
      return status;
    } catch (error) {
      if (!isRace(error)) throw error;
    }
    current = await sdk.data.get({ table: 'payments', id: current.id });
    const stored = text(current, 'status');
    if (stored === 'succeeded' || stored === 'not_supported') return stored;
  }
  throw Object.assign(new Error('the undo step kept changing'), { code: 'conflict' });
}

async function runStep(
  sdk: OrdersSdk,
  input: UndoInput,
  step: 'void' | 'capture' | 'refund',
  amount: string,
  effectApplied: (held: Record<string, Plain>) => StepStatus | null,
  call: (opKey: string) => Promise<unknown>,
): Promise<StepResult> {
  const opKey = stepKey(step, input.key);
  const claimed = await insertStepIfAbsent(sdk, {
    order_id: null,
    attempt_id: input.attempt_id,
    tender: input.tender,
    provider: input.provider,
    kind: step,
    amount,
    status: 'pending',
    provider_ref: input.session_id,
    op_key: opKey,
    error_code: null,
  });
  let row = claimed.row;
  if (!claimed.inserted) {
    const known = text(row, 'status');
    if (known === 'succeeded' || known === 'not_supported') return known;
    if (known === 'pending' && input.recover !== true) {
      return waitForStep(sdk, row.id, input.wait_ms);
    }
    try {
      row = await sdk.data.update({
        table: 'payments',
        id: row.id,
        patch: { status: 'pending', error_code: null },
        expected_version: row.version,
      });
    } catch (error) {
      if (!isRace(error)) throw error;
      return waitForStep(sdk, row.id, input.wait_ms);
    }
    let held: Record<string, Plain>;
    try {
      held = await readStatus(sdk, input.provider, input.session_id);
    } catch (error) {
      const code = codeOf(error);
      const stands = await settle(sdk, row, 'failed', code);
      if (stands === 'failed') await announce(sdk, input, step, code);
      return stands;
    }
    const applied = effectApplied(held);
    if (applied !== null) {
      return settle(sdk, row, applied, applied === 'not_supported' ? 'not_supported' : null);
    }
  }

  try {
    await call(opKey);
  } catch (error) {
    const code = codeOf(error);
    if (step === 'void' && code === 'not_supported') return settle(sdk, row, 'not_supported', code);
    const stands = await settle(sdk, row, 'failed', code);
    if (stands === 'failed') await announce(sdk, input, step, code);
    return stands;
  }
  return settle(sdk, row, 'succeeded', null);
}

async function hasStepRow(sdk: OrdersSdk, attemptId: string, opKey: string): Promise<boolean> {
  let cursor: string | null = null;
  do {
    const page = await sdk.data.list({ table: 'payments', where: { attempt_id: attemptId }, limit: 50, cursor });
    if (page.items.some((item) => item.op_key === opKey)) return true;
    cursor = page.next_cursor;
  } while (cursor !== null);
  return false;
}

export async function undoPayment(sdk: OrdersSdk, input: UndoInput): Promise<UndoOutcome> {
  if (input.status !== 'captured') {
    const voided = await runStep(
      sdk,
      input,
      'void',
      input.amount,
      (held) => {
        const s = str(held.status);
        if (s === 'canceled') return 'succeeded';
        if (s === 'captured' || s === 'refunded') return 'not_supported';
        return null;
      },
      () => callPayment(sdk, input.provider, 'voidPayment', { session_id: input.session_id }),
    );
    if (voided === 'succeeded') return { outcome: 'voided', step: null };
    if (voided === 'failed' || voided === 'in_progress') return { outcome: voided, step: 'void' };
  }

  // The void is not possible: read what the provider holds, then capture it and give it back.
  let held: Record<string, Plain>;
  try {
    held = await readStatus(sdk, input.provider, input.session_id);
  } catch (error) {
    await announce(sdk, input, 'status', codeOf(error));
    return { outcome: 'failed', step: 'status' };
  }
  const authorized = str(held.amount) || input.amount;
  const status = str(held.status);
  const alreadyCaptured = status === 'captured' || status === 'refunded';
  const captureClaimed =
    alreadyCaptured && input.status !== 'captured'
      ? await hasStepRow(sdk, input.attempt_id, stepKey('capture', input.key))
      : false;
  if (!alreadyCaptured || captureClaimed) {
    const captured = await runStep(
      sdk,
      input,
      'capture',
      authorized,
      (current) => {
        const s = str(current.status);
        return s === 'captured' || s === 'refunded' ? 'succeeded' : null;
      },
      () => callPayment(sdk, input.provider, 'capture', { session_id: input.session_id, amount: authorized }),
    );
    if (captured !== 'succeeded') {
      return { outcome: captured === 'in_progress' ? 'in_progress' : 'failed', step: 'capture' };
    }
  }
  const capturedAmount = str(held.captured);
  const toRefund = alreadyCaptured && capturedAmount !== '' && capturedAmount !== '0' ? capturedAmount : authorized;
  const refunded = await runStep(
    sdk,
    input,
    'refund',
    toRefund,
    (current) => (str(current.status) === 'refunded' ? 'succeeded' : null),
    (opKey) =>
      callPayment(sdk, input.provider, 'refund', {
        session_id: input.session_id,
        amount: toRefund,
        refund_key: opKey,
      }),
  );
  if (refunded === 'succeeded') return { outcome: 'refunded', step: null };
  return { outcome: refunded === 'in_progress' ? 'in_progress' : 'failed', step: 'refund' };
}
