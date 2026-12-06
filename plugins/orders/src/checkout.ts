import type { Plain, PluginContext } from '#sdk';
import { allocateOrderNumber, pickMode, readMode, type StoreMode } from './numbering.ts';
import {
  captureAfterPlacement,
  derivePaymentState,
  extendPendingHold,
  type LedgerRow,
  placementPlan,
  readCaptureMode,
  readStoreMode,
  summarize,
  tenderKey,
} from './payments.ts';
import {
  authorizeTenders,
  isPlaceable,
  MAX_TENDERS,
  parseTenderRequests,
  samePlan,
  splitTenders,
  storedTenders,
  type TenderRequest,
  type TenderState,
} from './tenders.ts';
import { ensureInitialChange, type OrdersSdk } from './transitions.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const SNAPSHOT_VERSION = 1;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

/** Test-only kill switch on globalThis so it reaches the loaded plugin module instance. */
const KILL_KEY = '__orders_kill_after__';

export function setKillAfter(step: string | null): void {
  (globalThis as Record<string, unknown>)[KILL_KEY] = step;
}

function maybeKill(step: string): void {
  const current = (globalThis as Record<string, unknown>)[KILL_KEY];
  if (current === step) {
    (globalThis as Record<string, unknown>)[KILL_KEY] = null;
    throw fail('unavailable', `killed after ${step}`);
  }
}

async function loadAttempt(ctx: PluginContext, attemptId: string): Promise<Row> {
  const page = await ctx.sdk.data.list({
    table: 'checkout_attempts',
    where: { attempt_id: attemptId },
    limit: 1,
  });
  const row = page.items[0] as Row | undefined;
  if (!row) throw fail('not_found', `checkout attempt ${attemptId} was not found`);
  return row;
}

async function patchAttempt(ctx: PluginContext, attempt: Row, patch: Record<string, Plain>): Promise<Row> {
  return (await ctx.sdk.data.update({
    table: 'checkout_attempts',
    id: String(attempt.id),
    patch,
    expected_version: attempt.version,
  })) as Row;
}

async function loadOrder(ctx: PluginContext, orderId: string): Promise<Row> {
  return (await ctx.sdk.data.get({ table: 'orders', id: orderId })) as Row;
}

type SnapLine = {
  line_id?: string;
  variant_id: string;
  title: string;
  sku: string;
  quantity: number;
  unit_price: string;
  line_total: string;
  tax_class: string;
  tax_lines: Plain;
};

type Snapshot = {
  currency: string;
  ship_to: Plain;
  subtotal: string;
  shipping: string;
  tax: string;
  total: string;
  lines: SnapLine[];
  email?: string | null;
  billing_address?: Plain | null;
  customer_id?: string | null;
};

async function orderAnswer(ctx: PluginContext, orderId: string): Promise<Plain> {
  const order = await loadOrder(ctx, orderId);
  const lines = await ctx.sdk.data.list({ table: 'order_lines', where: { order_id: orderId }, limit: 200 });
  return {
    status: 201,
    body: {
      ...order,
      lines: lines.items as Plain[],
    },
  };
}

async function ensureReserved(ctx: PluginContext, attempt: Row, attemptId: string, snap: Snapshot): Promise<Row> {
  if (['reserved', 'authorized', 'placed'].includes(String(attempt.state))) return attempt;
  const held = await ctx.sdk.plugins.call({
    plugin: 'inventory',
    service: 'reserve',
    input: {
      attempt_id: attemptId,
      lines: snap.lines.map((line) => ({
        variant_id: line.variant_id,
        quantity: line.quantity,
      })),
      kind: 'checkout',
    },
  });
  void held;
  const next = await patchAttempt(ctx, attempt, { state: 'reserved' });
  maybeKill('reserve');
  return next;
}

function isKill(error: unknown): boolean {
  return (
    (error as { code?: string })?.code === 'unavailable' && String((error as Error).message).startsWith('killed after')
  );
}

function tendersOf(attempt: Row): TenderState[] {
  const tenders = storedTenders(attempt.tenders);
  if (tenders === null) throw fail('conflict', 'the checkout attempt has no tender plan');
  return tenders;
}

/** Store the split on the attempt once; a retry must ask for the same split. */
async function ensurePlanned(
  ctx: PluginContext,
  attempt: Row,
  requests: TenderRequest[],
  snap: Snapshot,
): Promise<Row> {
  const plan = splitTenders(requests, snap.total);
  const stored = storedTenders(attempt.tenders);
  if (stored !== null) {
    if (!samePlan(stored, plan)) throw fail('conflict', 'this Idempotency-Key was used with a different payment split');
    return attempt;
  }
  return patchAttempt(ctx, attempt, {
    tenders: plan.map((item) => ({ ...item, session_id: null, status: null })) as Plain,
  });
}

async function ensureAuthorized(
  ctx: PluginContext,
  attempt: Row,
  attemptId: string,
  snap: Snapshot,
  tokens: string[],
): Promise<Row> {
  if (['authorized', 'placed'].includes(String(attempt.state))) return attempt;
  const sdk = ctx.sdk as unknown as OrdersSdk;
  let current = attempt;
  try {
    await authorizeTenders(sdk, {
      attemptId,
      tenders: tendersOf(current),
      tokens,
      currency: snap.currency,
      mode: await readStoreMode(sdk),
      captureMode: await readCaptureMode(sdk),
      save: async (tenders) => {
        current = await patchAttempt(ctx, current, { tenders: tenders as unknown as Plain });
      },
      step: maybeKill,
    });
  } catch (error) {
    if (isKill(error)) throw error;
    await ctx.sdk.plugins.call({
      plugin: 'inventory',
      service: 'release',
      input: { attempt_id: attemptId },
    });
    await patchAttempt(ctx, current, {
      state: 'failed',
      error_code: String((error as { code?: string })?.code ?? 'card_declined'),
    });
    throw error;
  }
  const next = await patchAttempt(ctx, current, { state: 'authorized' });
  maybeKill('authorize');
  return next;
}

type LedgerDraft = Record<string, Plain>;

/** One authorization row per tender, plus a capture row for a tender the provider already captured. */
function placementLedger(
  attemptId: string,
  tenders: TenderState[],
  authorizationStatus: 'succeeded' | 'pending',
): LedgerDraft[] {
  const rows: LedgerDraft[] = [];
  for (const item of tenders) {
    const key = tenderKey(attemptId, item.tender);
    const base = {
      attempt_id: attemptId,
      tender: item.tender,
      provider: item.provider,
      amount: item.amount,
      provider_ref: String(item.session_id),
    };
    rows.push({ ...base, kind: 'authorization', status: authorizationStatus, op_key: `auth:${key}` });
    if (item.status === 'captured') {
      rows.push({ ...base, kind: 'capture', status: 'succeeded', op_key: `capture:${key}` });
    }
  }
  return rows;
}

async function writeChildren(
  ctx: PluginContext,
  attempt: Row,
  order: Row,
  snap: Snapshot,
  ledger: LedgerDraft[],
): Promise<void> {
  const linesPage = await ctx.sdk.data.list({
    table: 'order_lines',
    where: { order_id: String(order.id) },
    limit: 1,
  });
  if (linesPage.items.length > 0) {
    if (String(attempt.state) !== 'placed' || attempt.order_id !== order.id) {
      await patchAttempt(ctx, attempt, {
        state: 'placed',
        order_id: String(order.id),
        error_code: null,
      });
    }
    return;
  }
  await ctx.sdk.data.batch({
    preconditions: [{ kind: 'row_exists', table: 'checkout_attempts', id: String(attempt.id) }],
    operations: [
      ...snap.lines.map((line) => ({
        op: 'insert' as const,
        table: 'order_lines',
        row: {
          order_id: String(order.id),
          variant_id: line.variant_id,
          title: line.title,
          sku: line.sku,
          unit_price: line.unit_price,
          quantity: line.quantity,
          line_total: line.line_total,
          tax_class: line.tax_class,
          tax_lines: line.tax_lines,
          currency: snap.currency,
        },
      })),
      ...ledger.map((row) => ({
        op: 'insert' as const,
        table: 'payments',
        row: { ...row, order_id: String(order.id) },
      })),
      {
        op: 'update' as const,
        table: 'checkout_attempts',
        id: String(attempt.id),
        patch: {
          state: 'placed',
          order_id: String(order.id),
          error_code: null,
        },
        expected_version: attempt.version,
      },
    ],
  });
}

async function ensurePlaced(ctx: PluginContext, attempt: Row, attemptId: string, snap: Snapshot): Promise<Row> {
  if (String(attempt.state) === 'placed' && attempt.order_id) {
    await ensureInitialChange(ctx.sdk as unknown as OrdersSdk, String(attempt.order_id));
    return attempt;
  }

  const existingOrders = await ctx.sdk.data.list({
    table: 'orders',
    where: { attempt_id: attemptId },
    limit: 1,
  });
  const existing = existingOrders.items[0] as Row | undefined;
  const planned = tendersOf(attempt);
  const tenders: TenderState[] = [];
  for (const item of planned) {
    const answer = (await ctx.sdk.slots.call({
      slot: 'payment',
      handler: 'getStatus',
      provider: item.provider,
      input: { session_id: String(item.session_id) },
    })) as { status: string };
    if (!isPlaceable(answer.status, planned.length)) {
      throw fail('conflict', `tender ${item.tender} answered ${answer.status} and cannot be placed`);
    }
    tenders.push({ ...item, status: answer.status });
  }
  // Several tenders are all authorized or captured; one tender may also be pending.
  const plan = placementPlan(tenders.length === 1 ? String(tenders[0]?.status) : 'authorized');
  const ledger = placementLedger(attemptId, tenders, plan.authorizationStatus);
  const states =
    plan.authorizationStatus === 'pending'
      ? plan.states
      : { ...plan.states, payment_state: derivePaymentState(summarize(ledger as LedgerRow[])) };
  const sdk = ctx.sdk as unknown as OrdersSdk;

  if (plan.extendHold) {
    await extendPendingHold(sdk, attemptId);
  }

  if (existing) {
    // Crash between order insert and initialChange: repair the ledger, then finish children.
    await ensureInitialChange(sdk, String(existing.id));
    maybeKill('initial_change');
    await writeChildren(ctx, attempt, existing, snap, ledger);
    const next = await loadAttempt(ctx, attemptId);
    maybeKill('placed');
    return next;
  }

  const mode = await pickMode(sdk, { is_test: attempt.is_test });
  const allocated = await allocateOrderNumber(sdk, { attemptId, mode });
  maybeKill('allocate');

  const placedAt = new Date().toISOString();
  const orderRow = {
    series: allocated.series,
    number: allocated.number,
    currency: snap.currency,
    ...states,
    subtotal: snap.subtotal,
    shipping_total: snap.shipping,
    tax_total: snap.tax,
    total: snap.total,
    ship_to: snap.ship_to,
    email: snap.email ?? null,
    billing_address: snap.billing_address ?? null,
    customer_id: snap.customer_id ?? null,
    exchange_rate: '1',
    snapshot_version: SNAPSHOT_VERSION,
    attempt_id: attemptId,
    placed_at: placedAt,
    is_test: allocated.is_test,
  };

  // Host assigns order id on insert; child rows need that id. Insert order, then the first change, then children.
  const order = (await ctx.sdk.data.insert({ table: 'orders', row: orderRow })) as Row;
  maybeKill('insert_order');

  await ensureInitialChange(sdk, String(order.id), placedAt, 'system');
  maybeKill('initial_change');

  await writeChildren(ctx, attempt, order, snap, ledger);

  const next = await loadAttempt(ctx, attemptId);
  maybeKill('placed');
  return next;
}

async function ensureCommitted(ctx: PluginContext, attempt: Row, attemptId: string): Promise<Row> {
  if (attempt.committed === true) return attempt;
  await ctx.sdk.plugins.call({
    plugin: 'inventory',
    service: 'commit',
    input: { attempt_id: attemptId },
  });
  const next = await patchAttempt(ctx, attempt, { committed: true });
  maybeKill('commit');
  return next;
}

async function ensureEmitted(ctx: PluginContext, attempt: Row, orderId: string): Promise<Row> {
  if (attempt.emitted === true) return attempt;
  await ctx.sdk.events.emit('order.placed', { order_id: orderId });
  const next = await patchAttempt(ctx, attempt, { emitted: true });
  maybeKill('emit');
  return next;
}

/**
 * Run or resume the checkout saga for one idempotency key.
 */
export async function runCheckout(
  ctx: PluginContext,
  input: {
    attempt_id: string;
    cart_id: string;
    payments: TenderRequest[];
  },
): Promise<Plain> {
  const attemptId = textOf(input.attempt_id, 'attempt_id');
  const cartId = textOf(input.cart_id, 'cart_id');
  const requests = input.payments;
  if (!Array.isArray(requests) || requests.length < 1 || requests.length > MAX_TENDERS) {
    throw fail('bad_input', `payments must be a list of 1 to ${MAX_TENDERS} tenders`);
  }

  const sdk = ctx.sdk as unknown as OrdersSdk;
  const storeMode: StoreMode = await readMode(sdk);

  const inserted = await ctx.sdk.data.insert_if_absent({
    table: 'checkout_attempts',
    key: ['attempt_id'],
    row: {
      attempt_id: attemptId,
      state: 'started',
      order_id: null,
      committed: false,
      emitted: false,
      error_code: null,
      cart_id: cartId,
      payment_provider: requests[0]?.provider ?? null,
      tenders: null,
      is_test: storeMode === 'test',
    },
  });

  let attempt = inserted.row as Row;
  // A retry keeps the mode recorded on the attempt; fill it only when an older row lacks the flag.
  if (typeof attempt.is_test !== 'boolean') {
    attempt = await patchAttempt(ctx, attempt, { is_test: storeMode === 'test' });
  }
  if (String(attempt.state) === 'failed') {
    throw fail(String(attempt.error_code ?? 'card_declined'), 'checkout previously failed');
  }

  if (String(attempt.state) === 'placed' || attempt.order_id) {
    attempt = await finalize(ctx, attempt, attemptId);
    return orderAnswer(ctx, String(attempt.order_id));
  }

  // Fresh or mid-flight attempt: price now, then continue from the current state.
  const snap = (await ctx.sdk.plugins.call({
    plugin: 'cart',
    service: 'snapshot',
    input: { cart_id: cartId },
  })) as Snapshot;
  maybeKill('snapshot');

  // The split is checked against the server total before any hold or provider call.
  attempt = await ensurePlanned(ctx, attempt, requests, snap);
  attempt = await ensureReserved(ctx, attempt, attemptId, snap);
  attempt = await ensureAuthorized(
    ctx,
    attempt,
    attemptId,
    snap,
    requests.map((item) => item.token),
  );
  attempt = await ensurePlaced(ctx, attempt, attemptId, snap);
  attempt = await finalize(ctx, attempt, attemptId);

  return orderAnswer(ctx, String(attempt.order_id));
}

async function finalize(ctx: PluginContext, attempt: Row, attemptId: string): Promise<Row> {
  let current = attempt;
  if (!current.order_id) {
    throw fail('conflict', 'finalize needs an order id');
  }
  const orderId = String(current.order_id);
  const order = await loadOrder(ctx, orderId);
  // Pending orders keep the hold and emit no order.placed until a payment event opens them.
  if (String(order.state) === 'pending') {
    return current;
  }
  current = await ensureCommitted(ctx, current, attemptId);
  current = await ensureEmitted(ctx, current, orderId);
  await captureAfterPlacement(ctx.sdk as unknown as OrdersSdk, { orderId, attemptId });
  return current;
}

export { asRecord, fail, headersOf, onlyKeys, textOf };

function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} must not include ${key}`);
  }
}

function headersOf(request: Record<string, Plain>): Record<string, string> {
  const raw = asRecord(request.headers) ?? {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key.toLowerCase()] = value;
  }
  return out;
}

/** Shared body and header parse for staff and store checkout routes. */
export async function handleCheckout(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['cart_id', 'payment', 'payments'], 'body');
  const cartId = textOf(body.cart_id, 'cart_id');
  const payments = parseTenderRequests(body);

  const headers = headersOf(request);
  const attemptId = headers['idempotency-key'];
  if (!attemptId) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');

  return runCheckout(ctx, {
    attempt_id: attemptId,
    cart_id: cartId,
    payments,
  });
}

/** Storefront checkout answer: id, number, state, payment state and totals only. */
export function publicCheckoutBody(answer: Plain): Plain {
  const record = asRecord(answer) ?? {};
  const body = asRecord(record.body) ?? {};
  return {
    status: record.status ?? 201,
    body: {
      id: body.id ?? null,
      number: body.number ?? null,
      state: body.state ?? null,
      payment_state: body.payment_state ?? null,
      currency: body.currency ?? null,
      subtotal: body.subtotal ?? null,
      shipping_total: body.shipping_total ?? null,
      tax_total: body.tax_total ?? null,
      total: body.total ?? null,
    },
  };
}
