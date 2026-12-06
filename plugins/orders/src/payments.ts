// Payment ledger: authorizations, captures, refunds and voids as rows, with capture timing.
// Provider calls go through the payment slot. A ledger row is claimed first (status pending)
// under a unique op_key, the provider is called, then the row and the order state move together.
import type { Plain } from '#sdk';
import { applyOrderChange, fail, listAll, type OrdersSdk, type Row, withFreshOrder } from './transitions.ts';

export type LedgerRow = {
  kind?: unknown;
  status?: unknown;
  amount?: unknown;
  op_key?: unknown;
  id?: unknown;
  [column: string]: unknown;
};
export type Totals = {
  authorized: bigint;
  captured: bigint;
  refunded: bigint;
  voided: bigint;
  pendingRefunds: bigint;
};
export type CaptureMode = 'automatic' | 'on_fulfillment' | 'manual';

const POSITIVE = /^[1-9][0-9]{0,18}$/;

/** Only rows whose status is `succeeded` count as money. */
export function summarize(rows: LedgerRow[], options: { ignoreOpKey?: string } = {}): Totals {
  const totals: Totals = { authorized: 0n, captured: 0n, refunded: 0n, voided: 0n, pendingRefunds: 0n };
  for (const row of rows) {
    const amount = BigInt(String(row.amount));
    if (row.status === 'succeeded') {
      if (row.kind === 'authorization') totals.authorized += amount;
      else if (row.kind === 'capture') totals.captured += amount;
      else if (row.kind === 'refund') totals.refunded += amount;
      else if (row.kind === 'void') totals.voided += amount;
    } else if (row.status === 'pending' && row.kind === 'refund' && row.op_key !== options.ignoreOpKey) {
      totals.pendingRefunds += amount;
    }
  }
  return totals;
}

export function derivePaymentState(t: Totals): string {
  if (t.refunded > 0n) return t.refunded >= t.captured ? 'refunded' : 'partially_refunded';
  if (t.captured > 0n) return t.captured >= t.authorized ? 'captured' : 'partially_captured';
  if (t.voided > 0n && t.voided >= t.authorized) return 'voided';
  return t.authorized > 0n ? 'authorized' : 'not_paid';
}

function positive(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || !POSITIVE.test(value)) {
    throw fail('bad_input', `${label} must be a string of minor units above zero`);
  }
  return BigInt(value);
}

export function captureAmount(t: Totals, requested?: string): bigint {
  const remaining = t.authorized - t.captured;
  if (remaining <= 0n) throw fail('bad_input', 'nothing is left to capture');
  if (requested === undefined) return remaining;
  const amount = positive(requested, 'amount');
  if (amount > remaining) {
    throw fail('bad_input', 'capture is more than the authorized amount', { remaining: String(remaining) });
  }
  return amount;
}

export function refundAmount(t: Totals, requested: unknown): bigint {
  const amount = positive(requested, 'amount');
  const balance = t.captured - t.refunded - t.pendingRefunds;
  if (amount > balance) {
    throw fail('bad_input', 'refund is more than the captured amount left', { balance: String(balance) });
  }
  return amount;
}

export function sessionInput(input: {
  orderId: string;
  amount: string;
  currency: string;
  mode: string;
  captureMode: string;
}) {
  return {
    order_id: input.orderId,
    amount: input.amount,
    currency: input.currency,
    capture_method: input.captureMode === 'automatic' ? 'automatic' : 'manual',
    test_mode: input.mode !== 'live',
  };
}

export async function readCaptureMode(sdk: Pick<OrdersSdk, 'settings'>): Promise<CaptureMode> {
  const value = await sdk.settings.get('capture_mode');
  return value === 'manual' || value === 'on_fulfillment' ? value : 'automatic';
}

export async function readStoreMode(sdk: Pick<OrdersSdk, 'settings'>): Promise<string> {
  const value = await sdk.settings.get('mode');
  return value === 'live' ? 'live' : 'test';
}

export type CaptureResult = { captured: boolean; replayed?: boolean; amount?: string };

export async function captureOrder(
  sdk: OrdersSdk,
  input: { orderId: string; amount?: string; opKey: string; actor?: string; now?: string },
): Promise<CaptureResult> {
  const order = await sdk.data.get({ table: 'orders', id: input.orderId });
  if (order.state === 'canceled') throw fail('conflict', 'a canceled order cannot be captured');
  const rows = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
  const existing = rows.find((row) => row.op_key === input.opKey);
  // Replay check comes before the payment_state guard so automatic retries after a successful capture work.
  if (existing?.status === 'succeeded') return { captured: true, replayed: true, amount: String(existing.amount) };
  if (existing?.status === 'failed') throw fail('conflict', 'a capture with this key failed; send a new key');
  if (order.payment_state !== 'authorized' && order.payment_state !== 'partially_captured') {
    throw fail('conflict', `payment is ${String(order.payment_state)} and cannot be captured`);
  }
  const auth = rows.find((row) => row.kind === 'authorization' && row.status === 'succeeded');
  if (!auth) throw fail('conflict', 'the order has no authorization to capture');
  const amount = existing
    ? BigInt(String(existing.amount))
    : captureAmount(summarize(rows as LedgerRow[]), input.amount);
  const claim = await sdk.data.insert_if_absent({
    table: 'payments',
    key: ['op_key'],
    row: {
      order_id: order.id,
      kind: 'capture',
      provider: auth.provider,
      amount: String(amount),
      status: 'pending',
      provider_ref: auth.provider_ref,
      op_key: input.opKey,
    },
  });
  try {
    const answer = (await sdk.slots.call({
      slot: 'payment',
      provider: String(auth.provider),
      handler: 'capture',
      input: { session_id: String(auth.provider_ref), amount: String(amount) },
    })) as { status?: string };
    if (answer.status !== 'captured') {
      throw fail('conflict', `the provider answered ${String(answer.status)} to a capture`);
    }
  } catch (error) {
    await sdk.data
      .update({
        table: 'payments',
        id: claim.row.id,
        patch: { status: 'failed' },
        expected_version: claim.row.version,
      })
      .catch(() => null);
    await sdk.events.emit('payment.capture_failed', {
      order_id: order.id,
      op_key: input.opKey,
      code: (error as { code?: string }).code ?? 'internal_error',
    });
    throw error;
  }
  await withFreshOrder(sdk, order.id, async (fresh) => {
    const ledger = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
    const mine = ledger.find((row) => row.op_key === input.opKey) as Row;
    const target = derivePaymentState(
      summarize(ledger.map((row) => (row.id === mine.id ? { ...row, status: 'succeeded' } : row)) as LedgerRow[]),
    );
    return applyOrderChange(sdk, {
      order: fresh,
      transitions: [{ dimension: 'payment', to: target }],
      kind: 'capture',
      summary: { amount: String(amount), op_key: input.opKey },
      actor: input.actor ?? 'system',
      now: input.now,
      extraOps: [
        {
          op: 'update',
          table: 'payments',
          id: mine.id,
          patch: { status: 'succeeded' },
          expected_version: mine.version,
        },
      ],
    });
  });
  return { captured: true, amount: String(amount) };
}

/** Automatic mode: capture right after placement, keyed by the attempt id. */
export async function captureAfterPlacement(
  sdk: OrdersSdk,
  input: { orderId: string; attemptId: string },
): Promise<CaptureResult | null> {
  if ((await readCaptureMode(sdk)) !== 'automatic') return null;
  try {
    return await captureOrder(sdk, { orderId: input.orderId, opKey: `capture:${input.attemptId}` });
  } catch {
    return { captured: false };
  }
}

const CAPTURE_STATES = new Set(['fulfilled', 'shipped']);
const PAST_STATES = new Set(['fulfilled', 'shipped', 'delivered']);

/** on_fulfillment mode: capture when fulfillment first reaches fulfilled or shipped. */
export async function captureOnFulfillment(
  sdk: OrdersSdk,
  input: { orderId: string; dimension: string; from: string; to: string },
): Promise<CaptureResult | null> {
  if ((await readCaptureMode(sdk)) !== 'on_fulfillment') return null;
  if (input.dimension !== 'fulfillment' || !CAPTURE_STATES.has(input.to) || PAST_STATES.has(input.from)) {
    return null;
  }
  try {
    return await captureOrder(sdk, { orderId: input.orderId, opKey: `fulfil:${input.orderId}` });
  } catch {
    return { captured: false };
  }
}

export type RefundResult = { refunded: string; replayed?: boolean };

export async function refundOrder(
  sdk: OrdersSdk,
  input: { orderId: string; amount: unknown; refundKey: string; actor: string; now?: string },
): Promise<RefundResult> {
  if (typeof input.refundKey !== 'string' || input.refundKey === '') {
    throw fail('bad_input', 'refund_key is required');
  }
  const opKey = `refund:${input.refundKey}`;
  const order = await sdk.data.get({ table: 'orders', id: input.orderId });
  const rows = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
  const existing = rows.find((row) => row.op_key === opKey);
  if (existing?.status === 'succeeded') return { refunded: String(existing.amount), replayed: true };
  if (existing?.status === 'failed') throw fail('conflict', 'a refund with this key failed; send a new key');
  const amount = existing
    ? BigInt(String(existing.amount))
    : refundAmount(summarize(rows as LedgerRow[], { ignoreOpKey: opKey }), input.amount);
  const capture = rows.find((row) => row.kind === 'capture' && row.status === 'succeeded');
  if (!capture) throw fail('bad_input', 'nothing is captured to refund');
  const claim = await sdk.data.insert_if_absent({
    table: 'payments',
    key: ['op_key'],
    row: {
      order_id: order.id,
      kind: 'refund',
      provider: capture.provider,
      amount: String(amount),
      status: 'pending',
      provider_ref: capture.provider_ref,
      op_key: opKey,
    },
  });
  try {
    await sdk.slots.call({
      slot: 'payment',
      provider: String(capture.provider),
      handler: 'refund',
      input: {
        session_id: String(capture.provider_ref),
        amount: String(amount),
        refund_key: input.refundKey,
      },
    });
  } catch (error) {
    await sdk.data
      .update({
        table: 'payments',
        id: claim.row.id,
        patch: { status: 'failed' },
        expected_version: claim.row.version,
      })
      .catch(() => null);
    throw error;
  }
  await withFreshOrder(sdk, order.id, async (fresh) => {
    const ledger = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
    const mine = ledger.find((row) => row.op_key === opKey) as Row;
    const target = derivePaymentState(
      summarize(ledger.map((row) => (row.id === mine.id ? { ...row, status: 'succeeded' } : row)) as LedgerRow[]),
    );
    return applyOrderChange(sdk, {
      order: fresh,
      transitions: [{ dimension: 'payment', to: target }],
      kind: 'refund',
      summary: { amount: String(amount), op_key: opKey },
      actor: input.actor,
      now: input.now,
      extraOps: [
        {
          op: 'update',
          table: 'payments',
          id: mine.id,
          patch: { status: 'succeeded' },
          expected_version: mine.version,
        },
      ],
    });
  });
  await sdk.audit.record({
    action: 'orders.refund',
    target: order.id,
    details: { amount: String(amount), refund_key: input.refundKey } as Plain,
  });
  return { refunded: String(amount) };
}
