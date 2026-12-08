// The checkout attempt in two halves. startAttempt prices the cart, stores the expected amount, holds the stock and
// opens the provider sessions. completeAttempt pays them and writes the authorization onto the attempt row before any
// later step, then checks the authorized amount and the hold and places the order. The browser, a provider event and
// the reconciliation job all finish an attempt through completeAttempt; the attempt row is the only state.
import type { Plain } from '#sdk';
import type { ConsentRecord } from './consent.ts';
import { emailHashOf, normalizeEmail } from './email.ts';
import { allocateOrderNumber, pickMode, readMode } from './numbering.ts';
import {
  captureAfterPlacement,
  derivePaymentState,
  extendPendingHold,
  type LedgerRow,
  placementPlan,
  readCaptureMode,
  readStoreMode,
  sessionInput,
  tenderKey,
  totalsOf,
} from './payments.ts';
import {
  authorizeTenders,
  isOpenDecline,
  isPlaceable,
  MAX_TENDERS,
  samePlan,
  splitTenders,
  storedTenders,
  type TenderState,
  voidTenders,
} from './tenders.ts';
import { ensureInitialChange, fail, type Row } from './transitions.ts';
import {
  type CheckoutSdk,
  type CompleteSource,
  codeOf,
  isKill,
  isRace,
  maybeKill,
  record,
  str,
  text,
} from './types.ts';
import { undoPayment } from './undo.ts';

const SNAPSHOT_VERSION = 1;
const MAX_ROUNDS = 6;
const MAX_PAYLOAD_BYTES = 4096;
const PAID = new Set(['authorized', 'captured']);
/** Failure reasons this plugin names itself; they reach callers as `conflict` with the reason in details. */
const OWN_REASONS = new Set(['hold_expired', 'amount_mismatch']);

export type TenderAsk = { provider: string; amount: string | null };
export type StartInput = {
  attempt_id: string;
  cart_id: string;
  payments: TenderAsk[];
  consent?: ConsentRecord | null;
};
export type CompleteInput = {
  attempt_id: string;
  source: CompleteSource;
  tokens?: string[];
  /** At most 4 KiB of string values, handed to `authorize` unchanged; never stored or logged. */
  provider_payload?: Record<string, string>;
};
export type CompleteResult =
  | { state: 'placed'; order_id: string }
  | { state: 'open'; status: string; code: string | null; redirect_url: string | null }
  | { state: 'failed'; code: string; undone: boolean; cause?: unknown };
type Step = CompleteResult | 'again';

type SnapLine = {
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
  discount_total?: string | null;
  discount_code?: string | null;
};

/** The error a caller sees for a failed attempt. */
export function failureError(code: string): Error {
  if (OWN_REASONS.has(code)) return fail('conflict', `checkout failed: ${code}`, { reason: code });
  return fail(code, 'checkout previously failed');
}

export async function loadAttempt(sdk: CheckoutSdk, attemptId: string): Promise<Row> {
  const page = await sdk.data.list({ table: 'checkout_attempts', where: { attempt_id: attemptId }, limit: 1 });
  const row = page.items[0];
  if (!row) throw fail('not_found', `checkout attempt ${attemptId} was not found`);
  return row;
}

async function patchAttempt(sdk: CheckoutSdk, attempt: Row, patch: Record<string, unknown>): Promise<Row> {
  return sdk.data.update({ table: 'checkout_attempts', id: attempt.id, patch, expected_version: attempt.version });
}

/** The inventory key of the attempt's stock hold: the attempt id, or the key of a hold taken again. */
export function holdOf(attempt: Row): string {
  return text(attempt, 'hold_id') || text(attempt, 'attempt_id');
}

export function tendersOf(attempt: Row): TenderState[] {
  const tenders = storedTenders(attempt.tenders);
  if (tenders === null) throw fail('conflict', 'the checkout attempt has no tender plan');
  return tenders;
}

const inventory = (sdk: CheckoutSdk, service: string, input: Record<string, Plain>) =>
  sdk.plugins.call({ plugin: 'inventory', service, input });

const getStatus = async (sdk: CheckoutSdk, item: TenderState) =>
  record(
    await sdk.slots.call({
      slot: 'payment',
      handler: 'getStatus',
      provider: item.provider,
      input: { session_id: String(item.session_id) },
    }),
    'payment getStatus',
  );

async function snapshotOf(sdk: CheckoutSdk, cartId: string): Promise<Snapshot> {
  return (await sdk.plugins.call({ plugin: 'cart', service: 'snapshot', input: { cart_id: cartId } })) as Snapshot;
}

const holdLines = (snap: Snapshot): Plain =>
  snap.lines.map((line) => ({ variant_id: line.variant_id, quantity: line.quantity }));

// ---------------------------------------------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------------------------------------------

export async function startAttempt(sdk: CheckoutSdk, input: StartInput): Promise<Row> {
  const attemptId = input.attempt_id;
  const asks = input.payments;
  if (!Array.isArray(asks) || asks.length < 1 || asks.length > MAX_TENDERS) {
    throw fail('bad_input', `payments must be a list of 1 to ${MAX_TENDERS} tenders`);
  }
  const storeMode = await readMode(sdk);
  const inserted = await sdk.data.insert_if_absent({
    table: 'checkout_attempts',
    key: ['attempt_id'],
    row: {
      attempt_id: attemptId,
      state: 'started',
      order_id: null,
      committed: false,
      emitted: false,
      error_code: null,
      cart_id: input.cart_id,
      payment_provider: asks[0]?.provider ?? null,
      tenders: null,
      is_test: storeMode === 'test',
      consent_terms_version: input.consent?.terms_version ?? null,
      consent_terms_at: input.consent?.terms_at ?? null,
      consent_marketing: input.consent?.marketing ?? null,
    },
  });
  let attempt = inserted.row;
  if (typeof attempt.cart_id === 'string' && attempt.cart_id !== input.cart_id) {
    throw fail('conflict', 'this Idempotency-Key was used for another cart');
  }
  // A retry keeps the mode recorded on the attempt; fill it only when an older row lacks the flag.
  if (typeof attempt.is_test !== 'boolean')
    attempt = await patchAttempt(sdk, attempt, { is_test: storeMode === 'test' });
  const state = text(attempt, 'state');
  if (state === 'failed') throw failureError(text(attempt, 'error_code') || 'card_declined');
  if (state !== 'started' && state !== 'reserved') {
    const stored = storedTenders(attempt.tenders);
    const amount = text(attempt, 'amount');
    if (state !== 'placed' && stored !== null && amount !== '' && !samePlan(stored, splitTenders(asks, amount))) {
      throw fail('conflict', 'this Idempotency-Key was used with a different payment split');
    }
    return attempt;
  }

  // Price now; the split is checked against the server total before any hold or provider call.
  const snap = await snapshotOf(sdk, input.cart_id);
  maybeKill('snapshot');
  attempt = await ensurePlanned(sdk, attempt, asks, snap);
  await holdStock(sdk, attempt, snap);
  maybeKill('reserve');
  return openSessions(sdk, attempt);
}

/** Store the split, the expected amount and the currency on the attempt once; a retry must ask for the same split. */
async function ensurePlanned(sdk: CheckoutSdk, attempt: Row, asks: TenderAsk[], snap: Snapshot): Promise<Row> {
  const plan = splitTenders(asks, snap.total);
  const stored = storedTenders(attempt.tenders);
  if (stored !== null) {
    if (!samePlan(stored, plan)) throw fail('conflict', 'this Idempotency-Key was used with a different payment split');
    return attempt;
  }
  return patchAttempt(sdk, attempt, {
    tenders: plan.map((item) => ({ ...item, session_id: null, status: null })),
    amount: snap.total,
    currency: snap.currency,
  });
}

async function holdStock(sdk: CheckoutSdk, attempt: Row, snap: Snapshot): Promise<void> {
  const held = record(
    await inventory(sdk, 'reserve', { attempt_id: holdOf(attempt), lines: holdLines(snap), kind: 'checkout' }),
    'inventory reserve',
  );
  if (held.state !== 'held') {
    await markFailed(sdk, text(attempt, 'attempt_id'), 'hold_expired');
    throw failureError('hold_expired');
  }
}

async function openSessions(sdk: CheckoutSdk, attempt: Row): Promise<Row> {
  const attemptId = text(attempt, 'attempt_id');
  const tenders = tendersOf(attempt);
  const single = tenders.length === 1;
  const mode = await readStoreMode(sdk);
  // Several tenders are authorized only; capture happens after every tender holds funds.
  const captureMode = single ? await readCaptureMode(sdk) : 'manual';
  let current = attempt;
  try {
    for (const item of tenders) {
      if (item.session_id !== null) continue;
      const session = record(
        await sdk.slots.call({
          slot: 'payment',
          handler: 'createSession',
          provider: item.provider,
          input: sessionInput({
            orderId: tenderKey(attemptId, item.tender),
            amount: item.amount,
            currency: text(current, 'currency'),
            mode,
            captureMode,
          }),
        }),
        'payment createSession',
      );
      item.session_id = str(session.session_id);
      item.status = 'created';
      current = await patchAttempt(sdk, current, {
        tenders,
        ...(single ? { session_id: item.session_id, client: session.client ?? null } : {}),
      });
    }
  } catch (error) {
    if (isRace(error)) throw error;
    await voidTenders(sdk, { attemptId, tenders });
    await releaseHold(sdk, current);
    await markFailed(sdk, attemptId, codeOf(error));
    throw error;
  }
  return patchAttempt(sdk, current, { state: 'session_open' });
}

// ---------------------------------------------------------------------------------------------------------------
// complete
// ---------------------------------------------------------------------------------------------------------------

function checkPayload(payload: unknown): void {
  if (payload === undefined) return;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw fail('bad_input', 'provider_payload must be an object of strings');
  }
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value !== 'string') throw fail('bad_input', 'provider_payload values must be strings');
    bytes += encoder.encode(key).length + encoder.encode(value).length;
  }
  if (bytes > MAX_PAYLOAD_BYTES) throw fail('payload_too_large', 'provider_payload is larger than 4 KiB');
}

/** Finish one attempt. Safe to call again and from several callers at once: each round re-reads the row. */
export async function completeAttempt(sdk: CheckoutSdk, input: CompleteInput): Promise<CompleteResult> {
  checkPayload(input.provider_payload);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const attempt = await loadAttempt(sdk, input.attempt_id);
    const state = text(attempt, 'state');
    let step: Step;
    if (state === 'placed') step = await finishPlaced(sdk, attempt);
    else if (state === 'failed')
      return { state: 'failed', code: text(attempt, 'error_code') || 'card_declined', undone: true };
    else if (state === 'authorized') step = await finishAuthorized(sdk, attempt, input.source);
    else if (state === 'session_open' || state === 'abandoned') {
      step =
        input.source === 'browser'
          ? await payFromBrowser(sdk, attempt, input)
          : await readProvider(sdk, attempt, input.source);
    } else throw fail('conflict', `the attempt is ${state || 'unknown'} and has no payment session to complete`);
    if (step !== 'again') return step;
  }
  throw fail('conflict', 'the attempt kept changing while it was being completed');
}

/** Every tender holds funds: the authorization goes on the row in the same update as the tender statuses. */
function authorizedPatch(tenders: TenderState[]): Record<string, unknown> {
  const single = tenders.length === 1 ? tenders[0] : undefined;
  return {
    tenders,
    state: 'authorized',
    provider_ref: single?.session_id ?? null,
    payment_status: single?.status ?? 'authorized',
  };
}

async function payFromBrowser(sdk: CheckoutSdk, attempt: Row, input: CompleteInput): Promise<Step> {
  const attemptId = text(attempt, 'attempt_id');
  let current = attempt;
  let lostRace = false;
  try {
    await authorizeTenders(sdk, {
      attemptId,
      tenders: tendersOf(attempt),
      tokens: input.tokens ?? [],
      ...(input.provider_payload === undefined ? {} : { payload: input.provider_payload }),
      currency: text(attempt, 'currency'),
      mode: await readStoreMode(sdk),
      captureMode: await readCaptureMode(sdk),
      // The first write after each provider answer; the last one records the authorization.
      save: async (tenders) => {
        const done = tenders.every((item) => isPlaceable(item.status, tenders.length));
        try {
          current = await patchAttempt(sdk, current, done ? authorizedPatch(tenders) : { tenders });
        } catch (error) {
          lostRace = isRace(error);
          throw error;
        }
      },
      step: maybeKill,
    });
  } catch (error) {
    if (lostRace) return 'again';
    if (isKill(error)) throw error;
    if (isOpenDecline(error)) {
      const details = (error as { details: Record<string, unknown> }).details;
      return { state: 'open', status: str(details.status), code: str(details.code) || null, redirect_url: null };
    }
    // authorizeTenders already voided every tender that held funds.
    await releaseHold(sdk, current);
    await markFailed(sdk, attemptId, codeOf(error));
    return { state: 'failed', code: codeOf(error), undone: true, cause: error };
  }
  return 'again';
}

// A provider event or the reconciliation job has no browser payload: it reads the status the provider plugin keeps
// current from its signed webhook, and never calls authorize.
async function readProvider(sdk: CheckoutSdk, attempt: Row, source: CompleteSource): Promise<Step> {
  const attemptId = text(attempt, 'attempt_id');
  const tenders = tendersOf(attempt);
  for (const item of tenders) {
    if (item.session_id === null) return { state: 'open', status: 'created', code: null, redirect_url: null };
    item.status = str((await getStatus(sdk, item)).status);
  }
  if (tenders.every((item) => PAID.has(String(item.status)))) {
    try {
      await patchAttempt(sdk, attempt, authorizedPatch(tenders));
    } catch (error) {
      if (!isRace(error)) throw error;
    }
    return 'again';
  }
  const ended = tenders.some((item) => item.status === 'declined' || item.status === 'canceled');
  if (ended && source === 'reconcile') {
    await voidTenders(sdk, { attemptId, tenders });
    await releaseHold(sdk, attempt);
    await markFailed(sdk, attemptId, 'card_declined');
    return { state: 'failed', code: 'card_declined', undone: true };
  }
  const waiting = tenders.find((item) => !PAID.has(String(item.status)));
  return { state: 'open', status: String(waiting?.status ?? ''), code: null, redirect_url: null };
}

async function finishAuthorized(sdk: CheckoutSdk, attempt: Row, source: CompleteSource): Promise<Step> {
  maybeKill('authorize');
  const unfinished = text(attempt, 'undo_reason');
  if (unfinished !== '') return undoAndFail(sdk, attempt, unfinished, source);

  // The authorize answer carries no amount: the provider's stored record must match what the shopper was asked.
  const currency = text(attempt, 'currency');
  for (const item of tendersOf(attempt)) {
    const held = await getStatus(sdk, item);
    if (str(held.amount) !== item.amount || (currency !== '' && str(held.currency) !== currency)) {
      return undoAndFail(sdk, attempt, 'amount_mismatch', source);
    }
  }
  const snap = await snapshotOf(sdk, text(attempt, 'cart_id'));
  const expected = text(attempt, 'amount');
  if (expected !== '' && (snap.total !== expected || snap.currency !== currency)) {
    return undoAndFail(sdk, attempt, 'amount_mismatch', source);
  }

  const held = await ensureHold(sdk, attempt, snap);
  if (held === 'lost') return undoAndFail(sdk, attempt, 'hold_expired', source);
  if (held === 'again') return 'again';
  try {
    await ensurePlaced(sdk, held, snap);
  } catch (error) {
    if (!isRace(error)) throw error;
  }
  return 'again';
}

/** The attempt row when its stock is held (lengthened, or taken again under a new key); 'lost' when it is gone. */
async function ensureHold(sdk: CheckoutSdk, attempt: Row, snap: Snapshot): Promise<Row | 'lost' | 'again'> {
  const holdId = holdOf(attempt);
  try {
    const extended = record(
      await inventory(sdk, 'extend_hold', { attempt_id: holdId, kind: 'checkout' }),
      'inventory extend_hold',
    );
    // expires_at is set only while reservations of the hold are still held.
    if (typeof extended.expires_at === 'string') return attempt;
  } catch (error) {
    if (codeOf(error) !== 'not_found') throw error;
  }
  // If another caller already finished or failed the attempt while we checked the hold, do not retake stock.
  const latest = await loadAttempt(sdk, text(attempt, 'attempt_id'));
  const latestState = text(latest, 'state');
  if (latestState === 'placed' || latestState === 'failed' || latest.committed === true) {
    return 'again';
  }
  // Inventory keeps one hold per key, so stock is taken again once, under its own key.
  const retake = `${text(attempt, 'attempt_id')}:hold`;
  if (holdId === retake) return 'lost';
  let taken: Record<string, Plain>;
  try {
    taken = record(
      await inventory(sdk, 'reserve', { attempt_id: retake, lines: holdLines(snap), kind: 'checkout' }),
      'inventory reserve',
    );
  } catch (error) {
    if (codeOf(error) === 'conflict') return 'lost';
    throw error;
  }
  if (taken.state !== 'held') return 'lost';
  try {
    return await patchAttempt(sdk, attempt, { hold_id: retake });
  } catch (error) {
    if (isRace(error)) return 'again';
    throw error;
  }
}

async function undoAndFail(sdk: CheckoutSdk, attempt: Row, reason: string, source: CompleteSource): Promise<Step> {
  // Writing the reason first bumps the row version, so a caller about to place this attempt loses its version
  // precondition, and the reconciliation job knows to finish the undo.
  let claimed = attempt;
  if (text(attempt, 'undo_reason') !== reason) {
    try {
      claimed = await patchAttempt(sdk, attempt, { undo_reason: reason });
    } catch (error) {
      if (isRace(error)) return 'again';
      throw error;
    }
  }
  const attemptId = text(claimed, 'attempt_id');
  let undone = true;
  for (const item of tendersOf(claimed)) {
    if (item.session_id === null) continue;
    const result = await undoPayment(sdk, {
      attempt_id: attemptId,
      tender: item.tender,
      provider: item.provider,
      session_id: item.session_id,
      amount: item.amount,
      key: tenderKey(attemptId, item.tender),
      status: item.status,
      recover: source === 'reconcile',
    });
    if (result.outcome !== 'voided' && result.outcome !== 'refunded') undone = false;
  }
  // A failed or in-progress step leaves the attempt authorized with its reason; the reconciliation job finishes it.
  if (!undone) return { state: 'failed', code: reason, undone: false };
  await releaseHold(sdk, claimed);
  await markFailed(sdk, attemptId, reason);
  return { state: 'failed', code: reason, undone: true };
}

// ---------------------------------------------------------------------------------------------------------------
// placement
// ---------------------------------------------------------------------------------------------------------------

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
  sdk: CheckoutSdk,
  attempt: Row,
  order: Row,
  snap: Snapshot,
  ledger: LedgerDraft[],
): Promise<void> {
  const linesPage = await sdk.data.list({ table: 'order_lines', where: { order_id: order.id }, limit: 1 });
  if (linesPage.items.length > 0) {
    if (text(attempt, 'state') !== 'placed' || attempt.order_id !== order.id) {
      await patchAttempt(sdk, attempt, { state: 'placed', order_id: order.id, error_code: null });
    }
    return;
  }
  await sdk.data.batch({
    preconditions: [{ kind: 'row_exists', table: 'checkout_attempts', id: attempt.id }],
    operations: [
      ...snap.lines.map((line) => ({
        op: 'insert',
        table: 'order_lines',
        row: {
          order_id: order.id,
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
      ...ledger.map((row) => ({ op: 'insert', table: 'payments', row: { ...row, order_id: order.id } })),
      {
        op: 'update',
        table: 'checkout_attempts',
        id: attempt.id,
        patch: { state: 'placed', order_id: order.id, error_code: null },
        expected_version: attempt.version,
      },
    ],
  });
}

async function ensurePlaced(sdk: CheckoutSdk, attempt: Row, snap: Snapshot): Promise<void> {
  const attemptId = text(attempt, 'attempt_id');
  const existing = (await sdk.data.list({ table: 'orders', where: { attempt_id: attemptId }, limit: 1 })).items[0];
  const planned = tendersOf(attempt);
  const tenders: TenderState[] = [];
  for (const item of planned) {
    const status = str((await getStatus(sdk, item)).status);
    if (!isPlaceable(status, planned.length)) {
      throw fail('conflict', `tender ${item.tender} answered ${status} and cannot be placed`);
    }
    tenders.push({ ...item, status });
  }
  // Several tenders are all authorized or captured; one tender may also be pending.
  const plan = placementPlan(tenders.length === 1 ? String(tenders[0]?.status) : 'authorized');
  const ledger = placementLedger(attemptId, tenders, plan.authorizationStatus);
  const states =
    plan.authorizationStatus === 'pending'
      ? plan.states
      : { ...plan.states, payment_state: derivePaymentState(totalsOf(ledger as LedgerRow[])) };

  if (plan.extendHold) await extendPendingHold(sdk, holdOf(attempt));

  if (existing) {
    // A caller stopped between the order insert and the children: repair the first change, then finish.
    maybeKill('insert_order');
    await ensureInitialChange(sdk, String(existing.id));
    maybeKill('initial_change');
    await writeChildren(sdk, attempt, existing, snap, ledger);
    return;
  }

  const mode = await pickMode(sdk, { is_test: attempt.is_test });
  const allocated = await allocateOrderNumber(sdk, { attemptId, mode });
  maybeKill('allocate');

  const placedAt = new Date().toISOString();
  const emailNormalized = normalizeEmail(snap.email);
  const emailHash = await emailHashOf(sdk, emailNormalized);
  // Host assigns order id on insert; child rows need that id. Insert order, then the first change, then children.
  const order = await sdk.data.insert({
    table: 'orders',
    row: {
      series: allocated.series,
      number: allocated.number,
      currency: snap.currency,
      ...states,
      subtotal: snap.subtotal,
      shipping_total: snap.shipping,
      tax_total: snap.tax,
      discount_total: snap.discount_total ?? null,
      discount_code: snap.discount_code ?? null,
      consent_terms_version: attempt.consent_terms_version ?? null,
      consent_terms_at: attempt.consent_terms_at ?? null,
      consent_marketing: attempt.consent_marketing ?? null,
      total: snap.total,
      ship_to: snap.ship_to,
      email: snap.email ?? null,
      email_normalized: emailNormalized,
      email_hash: emailHash,
      billing_address: snap.billing_address ?? null,
      customer_id: snap.customer_id ?? null,
      exchange_rate: '1',
      snapshot_version: SNAPSHOT_VERSION,
      attempt_id: attemptId,
      placed_at: placedAt,
      is_test: allocated.is_test,
    },
  });
  maybeKill('insert_order');

  await ensureInitialChange(sdk, String(order.id), placedAt, 'system');
  maybeKill('initial_change');

  await writeChildren(sdk, attempt, order, snap, ledger);
}

async function finishPlaced(sdk: CheckoutSdk, attempt: Row): Promise<Step> {
  maybeKill('placed');
  try {
    await finalize(sdk, attempt);
  } catch (error) {
    if (isRace(error)) return 'again';
    throw error;
  }
  return { state: 'placed', order_id: String(attempt.order_id) };
}

/** Commit the stock, announce the order and capture in automatic mode. Each step runs once. */
async function finalize(sdk: CheckoutSdk, attempt: Row): Promise<void> {
  const attemptId = text(attempt, 'attempt_id');
  const orderId = String(attempt.order_id);
  const order = await sdk.data.get({ table: 'orders', id: orderId });
  // Pending orders keep the hold and emit no order.placed until a payment event opens them.
  if (order.state === 'pending') return;
  let current = attempt;
  if (current.committed !== true) {
    await inventory(sdk, 'commit', { attempt_id: holdOf(current) });
    current = await patchAttempt(sdk, current, { committed: true });
  }
  maybeKill('commit');
  if (current.emitted !== true) {
    // The event cannot join a data write, so the flag is claimed first: of two callers finishing at once only the
    // one whose versioned update wins announces the order; the other reads again and finds it announced.
    current = await patchAttempt(sdk, current, { emitted: true });
    try {
      await sdk.events.emit('order.placed', { order_id: orderId });
    } catch (error) {
      await patchAttempt(sdk, current, { emitted: false }).catch(() => undefined);
      throw error;
    }
  }
  maybeKill('emit');
  await captureAfterPlacement(sdk, { orderId, attemptId });
}

// ---------------------------------------------------------------------------------------------------------------
// small steps shared with the reconciliation job
// ---------------------------------------------------------------------------------------------------------------

export async function releaseHold(sdk: CheckoutSdk, attempt: Row): Promise<void> {
  try {
    await inventory(sdk, 'release', { attempt_id: holdOf(attempt) });
  } catch (error) {
    // Nothing was held under this key: there is nothing to give back.
    if (codeOf(error) !== 'not_found') throw error;
  }
}

/** End the attempt `failed` unless it is already final. Reads again on a lost update. */
export async function markFailed(sdk: CheckoutSdk, attemptId: string, code: string): Promise<void> {
  for (let tries = 0; tries < 3; tries += 1) {
    const attempt = await loadAttempt(sdk, attemptId);
    const state = text(attempt, 'state');
    if (state === 'placed' || state === 'failed') return;
    try {
      await patchAttempt(sdk, attempt, { state: 'failed', error_code: code });
      return;
    } catch (error) {
      if (!isRace(error)) throw error;
    }
  }
  throw fail('conflict', 'the attempt kept changing while it was being ended');
}
