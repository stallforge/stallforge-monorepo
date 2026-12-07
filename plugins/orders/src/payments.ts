// Payment ledger: authorizations, captures, refunds and voids as rows, with capture timing.
// Provider calls go through the payment slot. A ledger row is claimed first (status pending)
// under a unique op_key, the provider is called, then the row and the order state move together.
import type { Plain } from '#sdk';
import {
  derivePaymentState,
  type LedgerRow,
  type Part,
  planCapture,
  planRefund,
  tenderOf,
  tendersIn,
  totalsOf,
} from './ledger.ts';
import {
  applyOrderChange,
  fail,
  listAll,
  type OrdersSdk,
  placementStates,
  type Row,
  withFreshOrder,
} from './transitions.ts';

export type CaptureMode = 'automatic' | 'on_fulfillment' | 'manual';
export type { LedgerRow, Totals } from './ledger.ts';
export { derivePaymentState, summarize, tenderOf, totalsOf } from './ledger.ts';

/** Provider-side key for one tender of one checkout attempt. */
export function tenderKey(attemptId: string, tender: number): string {
  return `${attemptId}:${tender}`;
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

/** Ledger key of one tender's share of an operation. */
export function partKey(opKey: string, tender: number): string {
  return `${opKey}:${tender}`;
}

type RunParts = {
  orderId: string;
  kind: 'capture' | 'refund';
  opKey: string;
  tender?: number;
  /** Runs only when no row exists for this key; throws before any provider call. */
  plan(rows: Row[], order: Row): Part[];
  call(row: Row): Promise<void>;
  actor: string;
  now?: string;
};

type PartsResult = { amount: bigint; parts: Part[]; replayed: boolean };

/**
 * Claim one pending ledger row per tender share in one batch, call the provider per share in order,
 * and move each row and the order payment state together. The same key replays or resumes.
 */
async function runParts(sdk: OrdersSdk, input: RunParts): Promise<PartsResult> {
  const keysFor = (rows: Row[]) =>
    (input.tender === undefined ? tendersIn(rows as LedgerRow[]) : [input.tender]).map((t) => partKey(input.opKey, t));
  const mineOf = (rows: Row[]) => {
    const keys = keysFor(rows);
    return rows.filter((row) => keys.includes(String(row.op_key)));
  };
  const order = await sdk.data.get({ table: 'orders', id: input.orderId });
  let rows = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
  let mine = mineOf(rows);
  if (mine.length === 0) {
    const parts = input.plan(rows, order);
    const sources = parts.map((part) => {
      const source = rows.find(
        (row) => row.kind === 'authorization' && row.status === 'succeeded' && tenderOf(row) === part.tender,
      );
      if (!source) throw fail('conflict', `tender ${part.tender} has no authorization`);
      return { part, source };
    });
    try {
      await sdk.data.batch({
        operations: sources.map(({ part, source }) => ({
          op: 'insert',
          table: 'payments',
          row: {
            order_id: order.id,
            tender: part.tender,
            kind: input.kind,
            provider: source.provider,
            amount: String(part.amount),
            status: 'pending',
            provider_ref: source.provider_ref,
            op_key: partKey(input.opKey, part.tender),
          },
        })),
      });
    } catch (error) {
      // Another request with the same key claimed first; fall through to its rows.
      if ((error as { code?: string })?.code !== 'conflict') throw error;
    }
    rows = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
    mine = mineOf(rows);
  }
  const ascending = input.kind === 'capture';
  mine.sort((a, b) => (ascending ? tenderOf(a) - tenderOf(b) : tenderOf(b) - tenderOf(a)));
  const parts = mine.map((row) => ({ tender: tenderOf(row), amount: BigInt(String(row.amount)) }));
  const amount = parts.reduce((sum, part) => sum + part.amount, 0n);
  if (mine.some((row) => row.status === 'failed')) {
    throw fail('conflict', `a ${input.kind} with this key failed; send a new key`);
  }
  const pending = mine.filter((row) => row.status === 'pending');
  if (pending.length === 0) return { amount, parts, replayed: true };
  for (const [index, row] of pending.entries()) {
    try {
      await input.call(row);
    } catch (error) {
      for (const left of pending.slice(index)) {
        const fresh = await sdk.data.get({ table: 'payments', id: left.id });
        await sdk.data
          .update({ table: 'payments', id: left.id, patch: { status: 'failed' }, expected_version: fresh.version })
          .catch(() => null);
      }
      throw error;
    }
    await withFreshOrder(sdk, order.id, async (fresh) => {
      const ledger = await listAll(sdk, { table: 'payments', where: { order_id: order.id } });
      const current = ledger.find((item) => item.id === row.id) as Row;
      const target = derivePaymentState(
        totalsOf(ledger.map((item) => (item.id === row.id ? { ...item, status: 'succeeded' } : item)) as LedgerRow[]),
      );
      return applyOrderChange(sdk, {
        order: fresh,
        transitions: [{ dimension: 'payment', to: target }],
        kind: input.kind,
        summary: { amount: String(row.amount), op_key: String(row.op_key), tender: tenderOf(row) },
        actor: input.actor,
        now: input.now,
        extraOps: [
          {
            op: 'update',
            table: 'payments',
            id: current.id,
            patch: { status: 'succeeded' },
            expected_version: current.version,
          },
        ],
      });
    });
  }
  return { amount, parts, replayed: false };
}

/** Capture all or part of the order; with no tender, shares fill tenders first to last. */
export async function captureOrder(
  sdk: OrdersSdk,
  input: { orderId: string; amount?: string; opKey: string; tender?: number; actor?: string; now?: string },
): Promise<CaptureResult> {
  const order = await sdk.data.get({ table: 'orders', id: input.orderId });
  if (order.state === 'canceled') throw fail('conflict', 'a canceled order cannot be captured');
  // Replay comes before the payment_state guard so automatic retries after a successful capture work.
  const result = await runParts(sdk, {
    orderId: input.orderId,
    kind: 'capture',
    opKey: input.opKey,
    tender: input.tender,
    plan: (rows, fresh) => {
      if (fresh.payment_state !== 'authorized' && fresh.payment_state !== 'partially_captured') {
        throw fail('conflict', `payment is ${String(fresh.payment_state)} and cannot be captured`);
      }
      const scoped = input.tender === undefined ? rows : rows.filter((row) => tenderOf(row) === input.tender);
      if (!scoped.some((row) => row.kind === 'authorization' && row.status === 'succeeded')) {
        throw fail('conflict', 'the order has no authorization to capture');
      }
      return planCapture(scoped as LedgerRow[], input.amount);
    },
    call: async (row) => {
      try {
        const answer = (await sdk.slots.call({
          slot: 'payment',
          provider: String(row.provider),
          handler: 'capture',
          input: { session_id: String(row.provider_ref), amount: String(row.amount) },
        })) as { status?: string };
        if (answer.status !== 'captured') {
          throw fail('conflict', `the provider answered ${String(answer.status)} to a capture`);
        }
      } catch (error) {
        await sdk.events.emit('payment.capture_failed', {
          order_id: order.id,
          op_key: String(row.op_key),
          code: (error as { code?: string }).code ?? 'internal_error',
        });
        throw error;
      }
    },
    actor: input.actor ?? 'system',
    now: input.now,
  });
  return { captured: true, amount: String(result.amount), ...(result.replayed ? { replayed: true } : {}) };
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
  const tenders = tendersIn(
    rows.filter((row) => row.kind === 'authorization' && row.status === 'succeeded') as LedgerRow[],
  );
  if (tenders.length === 0) return { captured: false };
  let captured = 0n;
  let replayed = true;
  for (const tender of tenders) {
    try {
      const result = await captureOrder(sdk, { orderId: input.orderId, opKey: `capture:${input.attemptId}`, tender });
      captured += BigInt(result.amount ?? '0');
      replayed &&= result.replayed === true;
    } catch {
      return { captured: false };
    }
  }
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

/** The inventory key holding an order's stock: the attempt id, unless checkout took the hold again under a new key. */
export async function holdIdFor(sdk: OrdersSdk, attemptId: string): Promise<string> {
  const page = await sdk.data.list({ table: 'checkout_attempts', where: { attempt_id: attemptId }, limit: 1 });
  const holdId = page.items[0]?.hold_id;
  return typeof holdId === 'string' && holdId !== '' ? holdId : attemptId;
}

/** Resolve the tender index of a payment row belonging to an order. */
export async function tenderFor(sdk: OrdersSdk, orderId: string, paymentId: string): Promise<number> {
  const rows = await listAll(sdk, { table: 'payments', where: { order_id: orderId } });
  const chosen = rows.find((row) => row.id === paymentId);
  if (!chosen) throw fail('not_found', `payment ${paymentId} is not on order ${orderId}`);
  return tenderOf(chosen);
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
        input: { attempt_id: await holdIdFor(sdk, base.attemptId) },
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
        input: { attempt_id: await holdIdFor(sdk, outcome.attemptId) },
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

export type RefundResult = { refunded: string; replayed?: boolean; parts: { tender: number; amount: string }[] };

/**
 * Refund against the tenders from the last to the first (or one tender), each up to its
 * captured-minus-refunded balance; one provider call per tender keyed by the refund key and tender.
 */
export async function refundOrder(
  sdk: OrdersSdk,
  input: { orderId: string; amount: unknown; refundKey: string; tender?: number; actor: string; now?: string },
): Promise<RefundResult> {
  if (typeof input.refundKey !== 'string' || input.refundKey === '') {
    throw fail('bad_input', 'refund_key is required');
  }
  const result = await runParts(sdk, {
    orderId: input.orderId,
    kind: 'refund',
    opKey: `refund:${input.refundKey}`,
    plan: (rows) => planRefund(rows as LedgerRow[], input.amount, input.tender),
    call: async (row) => {
      await sdk.slots.call({
        slot: 'payment',
        provider: String(row.provider),
        handler: 'refund',
        input: {
          session_id: String(row.provider_ref),
          amount: String(row.amount),
          refund_key: partKey(input.refundKey, tenderOf(row)),
        },
      });
    },
    actor: input.actor,
    now: input.now,
  });
  const parts = result.parts.map((part) => ({ tender: part.tender, amount: String(part.amount) }));
  if (result.replayed) return { refunded: String(result.amount), replayed: true, parts };
  await sdk.audit.record({
    action: 'orders.refund',
    target: input.orderId,
    details: { amount: String(result.amount), refund_key: input.refundKey, parts } as Plain,
  });
  return { refunded: String(result.amount), parts };
}
