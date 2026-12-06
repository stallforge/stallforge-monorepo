// Automatic payment undo: void when the provider supports it, otherwise capture the authorized payment and refund
// it. Each step is one ledger row claimed under a unique op_key before the provider call, so a repeated undo with
// the same key never runs a finished step again. A failed step is a failed row plus `payment.undo_failed`; the
// caller leaves the attempt for the reconciliation job, which runs the same undo again.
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
};

export type UndoStep = 'void' | 'status' | 'capture' | 'refund';
export type UndoOutcome = { outcome: 'voided' | 'refunded' | 'failed'; step: UndoStep | null };

type StepStatus = 'succeeded' | 'not_supported' | 'failed';

const callPayment = (sdk: OrdersSdk, provider: string, handler: string, input: Record<string, Plain>) =>
  sdk.slots.call({ slot: 'payment', provider, handler, input });

async function announce(sdk: OrdersSdk, input: UndoInput, step: UndoStep, code: string): Promise<void> {
  await sdk.events.emit('payment.undo_failed', {
    attempt_id: input.attempt_id,
    tender: input.tender,
    provider: input.provider,
    step,
    code,
  });
}

/**
 * Writes the step's result and answers the result that stands. Two callers undoing the same payment at once share
 * one row: when the other one already wrote a final result, that result stands; a pending or failed row is overwritten.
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
  call: () => Promise<unknown>,
): Promise<StepStatus> {
  const claimed = await sdk.data.insert_if_absent({
    table: 'payments',
    key: ['op_key'],
    row: {
      order_id: null,
      attempt_id: input.attempt_id,
      tender: input.tender,
      provider: input.provider,
      kind: step,
      amount,
      status: 'pending',
      provider_ref: input.session_id,
      op_key: `undo-${step}:${input.key}`,
      error_code: null,
    },
  });
  const known = text(claimed.row, 'status');
  if (known === 'succeeded' || known === 'not_supported') return known;
  // A pending row is a step that stopped between the provider call and this update; the payment contract makes
  // void, capture and refund (through refund_key) safe to repeat, so it runs again.
  try {
    await call();
  } catch (error) {
    const code = codeOf(error);
    if (step === 'void' && code === 'not_supported') return settle(sdk, claimed.row, 'not_supported', code);
    const stands = await settle(sdk, claimed.row, 'failed', code);
    if (stands === 'failed') await announce(sdk, input, step, code);
    return stands;
  }
  return settle(sdk, claimed.row, 'succeeded', null);
}

export async function undoPayment(sdk: OrdersSdk, input: UndoInput): Promise<UndoOutcome> {
  if (input.status !== 'captured') {
    const voided = await runStep(sdk, input, 'void', input.amount, () =>
      callPayment(sdk, input.provider, 'voidPayment', { session_id: input.session_id }),
    );
    if (voided === 'succeeded') return { outcome: 'voided', step: null };
    if (voided === 'failed') return { outcome: 'failed', step: 'void' };
  }

  // The void is not possible: read what the provider holds, then capture it and give it back.
  let held: Record<string, Plain>;
  try {
    held = record(
      await callPayment(sdk, input.provider, 'getStatus', { session_id: input.session_id }),
      'payment getStatus',
    );
  } catch (error) {
    await announce(sdk, input, 'status', codeOf(error));
    return { outcome: 'failed', step: 'status' };
  }
  const authorized = str(held.amount) || input.amount;
  const alreadyCaptured = str(held.status) === 'captured';
  if (!alreadyCaptured) {
    const captured = await runStep(sdk, input, 'capture', authorized, () =>
      callPayment(sdk, input.provider, 'capture', { session_id: input.session_id, amount: authorized }),
    );
    if (captured !== 'succeeded') return { outcome: 'failed', step: 'capture' };
  }
  const capturedAmount = str(held.captured);
  const toRefund = alreadyCaptured && capturedAmount !== '' && capturedAmount !== '0' ? capturedAmount : authorized;
  const refunded = await runStep(sdk, input, 'refund', toRefund, () =>
    callPayment(sdk, input.provider, 'refund', {
      session_id: input.session_id,
      amount: toRefund,
      refund_key: `undo-refund:${input.key}`,
    }),
  );
  return refunded === 'succeeded' ? { outcome: 'refunded', step: null } : { outcome: 'failed', step: 'refund' };
}
