// Payment ledger: authorizations, captures, refunds and voids as rows, with capture timing.
// Provider calls go through the payment slot. A ledger row is claimed first (status pending)
// under a unique op_key, the provider is called, then the row and the order state move together.
import type { Plain } from '#sdk';
import {
  applyOrderChange,
  fail,
  listAll,
  type OrdersSdk,
  placementStates,
  type Row,
  withFreshOrder,
} from './transitions.ts';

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

/** Provider-side key for one tender of one checkout attempt. */
export function tenderKey(attemptId: string, tender: number): string {
  return `${attemptId}:${tender}`;
}

/** Ledger rows written before tenders existed belong to the first tender. */
export function tenderOf(row: { [column: string]: unknown }): number {
  return typeof row.tender === 'number' ? row.tender : 0;
}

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
  input: { orderId: string; amount?: string; opKey: string; tender?: number; actor?: string; now?: string },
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
  const scoped = input.tender === undefined ? rows : rows.filter((row) => tenderOf(row) === input.tender);
  const auth = scoped.find((row) => row.kind === 'authorization' && row.status === 'succeeded');
  if (!auth) throw fail('conflict', 'the order has no authorization to capture');
  const amount = existing
    ? BigInt(String(existing.amount))
    : captureAmount(summarize(scoped as LedgerRow[]), input.amount);
  const claim = await sdk.data.insert_if_absent({
    table: 'payments',
    key: ['op_key'],
    row: {
      order_id: order.id,
      tender: tenderOf(auth),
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

/** Automatic mode: capture each tender for its own amount right after placement, keyed per tender. */
export async function captureAfterPlacement(
  sdk: OrdersSdk,
  input: { orderId: string; attemptId: string },
): Promise<CaptureResult | null> {
  if ((await readCaptureMode(sdk)) !== 'automatic') return null;
  const order = await sdk.data.get({ table: 'orders', id: input.orderId });
  // Pending orders wait for a payment event; never capture here.
  if (order.state === 'pending' || order.payment_state === 'not_paid') return { captured: false };
  const rows = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
  const tenders = [
    ...new Set(
      rows.filter((row) => row.kind === 'authorization' && row.status === 'succeeded').map((row) => tenderOf(row)),
    ),
  ].sort((a, b) => a - b);
  let captured = 0n;
  let replayed = tenders.length > 0;
  for (const tender of tenders) {
    try {
      const result = await captureOrder(sdk, {
        orderId: input.orderId,
        opKey: `capture:${tenderKey(input.attemptId, tender)}`,
        tender,
      });
      captured += BigInt(result.amount ?? '0');
      replayed &&= result.replayed === true;
    } catch {
      return { captured: false };
    }
  }
  if (tenders.length === 0) return { captured: false };
  return { captured: true, amount: String(captured), ...(replayed ? { replayed: true } : {}) };
}

export type PlacementPlan = {
  states: ReturnType<typeof placementStates>;
  authorizationStatus: 'succeeded' | 'pending';
  extendHold: boolean;
};

/** Map an authorize (or getStatus) answer to order placement fields. */
export function placementPlan(authorizeStatus: string): PlacementPlan {
  switch (authorizeStatus) {
    case 'pending':
      return {
        states: placementStates({ authorization: 'pending' }),
        authorizationStatus: 'pending',
        extendHold: true,
      };
    case 'authorized':
      return {
        states: placementStates({ authorization: 'authorized' }),
        authorizationStatus: 'succeeded',
        extendHold: false,
      };
    case 'captured':
      return {
        states: placementStates({ authorization: 'captured' }),
        authorizationStatus: 'succeeded',
        extendHold: false,
      };
    default:
      throw fail('conflict', `an authorization answer of ${authorizeStatus} does not place an order`);
  }
}

export async function extendPendingHold(sdk: Pick<OrdersSdk, 'plugins'>, attemptId: string): Promise<void> {
  await sdk.plugins.call({
    plugin: 'inventory',
    service: 'extend_hold',
    input: { attempt_id: attemptId, kind: 'pending' },
  });
}

const EVENT_STATUSES = new Set(['authorized', 'captured', 'failed']);

export type PaymentEventResult = { applied: boolean; reason?: string; order_id: string };

/**
 * Apply a provider outcome for a pending authorization. Callable only as a host service
 * (no route). Repeated events are no-ops; unknown provider_ref is not_found.
 */
export async function paymentEvent(sdk: OrdersSdk, input: Record<string, unknown>): Promise<PaymentEventResult> {
  const provider = input.provider;
  const ref = input.provider_ref;
  const status = input.status;
  if (typeof provider !== 'string' || provider === '') throw fail('bad_input', 'provider is required');
  if (typeof ref !== 'string' || ref === '') throw fail('bad_input', 'provider_ref is required');
  if (typeof status !== 'string' || !EVENT_STATUSES.has(status)) {
    throw fail('bad_input', 'status must be authorized, captured or failed');
  }
  const hits = await listAll(sdk, { table: 'payments', where: { provider_ref: ref } });
  const auth = hits.find((row) => row.kind === 'authorization' && row.provider === provider);
  if (!auth) throw fail('not_found', 'no payment with this provider reference');
  const orderId = String(auth.order_id);

  type Outcome = {
    order_id: string;
    attemptId: string;
    applied: boolean;
    reason?: string;
    opened?: boolean;
  };

  const outcome = await withFreshOrder(sdk, orderId, async (order): Promise<Outcome> => {
    const row = await sdk.data.get({ table: 'payments', id: String(auth.id) });
    const pending = order.state === 'pending';
    const base = { order_id: orderId, attemptId: String(order.attempt_id) };
    const summary: Record<string, Plain> = { status, provider_ref: ref };

    if (status === 'failed') {
      if (!pending) return { ...base, applied: false, reason: 'not_pending' };
      await sdk.plugins.call({
        plugin: 'inventory',
        service: 'release',
        input: { attempt_id: base.attemptId },
      });
      await applyOrderChange(sdk, {
        order,
        transitions: [
          { dimension: 'order', to: 'canceled' },
          { dimension: 'payment', to: 'failed' },
        ],
        kind: 'payment_event',
        summary,
        actor: 'provider',
        extraOps: [
          {
            op: 'update',
            table: 'payments',
            id: row.id,
            patch: { status: 'failed' },
            expected_version: row.version,
          },
        ],
      });
      return { ...base, applied: true };
    }

    const wantsCaptured = status === 'captured';
    const laterCapture = !pending && wantsCaptured && order.payment_state === 'authorized';
    if (!pending && !laterCapture) return { ...base, applied: false, reason: 'already_applied' };
    const target = wantsCaptured ? 'captured' : 'authorized';
    const extraOps: Record<string, unknown>[] = [];
    if (row.status === 'pending') {
      extraOps.push({
        op: 'update',
        table: 'payments',
        id: row.id,
        patch: { status: 'succeeded' },
        expected_version: row.version,
      });
    }
    if (wantsCaptured) {
      extraOps.push({
        op: 'insert',
        table: 'payments',
        row: {
          order_id: orderId,
          tender: tenderOf(row),
          kind: 'capture',
          provider,
          amount: row.amount,
          status: 'succeeded',
          provider_ref: ref,
          op_key: `event:${ref}:captured`,
        },
      });
    }
    await applyOrderChange(sdk, {
      order,
      transitions: pending
        ? [
            { dimension: 'order', to: 'open' },
            { dimension: 'payment', to: target },
          ]
        : [{ dimension: 'payment', to: target }],
      kind: 'payment_event',
      summary,
      actor: 'provider',
      extraOps,
    });
    return { ...base, applied: true, opened: pending };
  });

  if (status !== 'failed') {
    try {
      await sdk.plugins.call({
        plugin: 'inventory',
        service: 'commit',
        input: { attempt_id: outcome.attemptId },
      });
    } catch (error) {
      if (outcome.applied) throw error;
    }
  }
  return {
    applied: outcome.applied,
    ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
    order_id: orderId,
  };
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
      tender: tenderOf(capture),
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
