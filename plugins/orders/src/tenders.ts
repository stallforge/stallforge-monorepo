// Tenders: one order paid by up to three payment records, each from any payment provider.
// The split is checked against the server total before any provider call. Authorization runs
// tender by tender in listed order and is all-or-nothing: when one tender fails, every tender
// already authorized is voided. Tokens are only passed to the provider; they are never stored.
import type { Plain } from '#sdk';
import { parseMinor } from '#sdk/money';
import { type CaptureMode, sessionInput, tenderKey } from './payments.ts';
import { fail, type OrdersSdk } from './transitions.ts';
import { isKill } from './types.ts';

export const MAX_TENDERS = 3;

const POSITIVE = /^[1-9][0-9]{0,18}$/;
const TENDER_KEYS = ['provider', 'token', 'amount'];

export type TenderRequest = { provider: string; token: string; amount: string | null };
export type TenderPlan = { tender: number; provider: string; amount: string };
export type TenderState = TenderPlan & { session_id: string | null; status: string | null };

function record(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function amountOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || !POSITIVE.test(value)) {
    throw fail('bad_input', `${label} must be a string of minor units above zero`);
  }
  parseMinor(value, label);
  return value;
}

function tenderRequest(value: unknown, label: string, allowAmount: boolean): TenderRequest {
  const body = record(value);
  if (body === null) throw fail('bad_input', `${label} must be an object`);
  for (const key of Object.keys(body)) {
    if (!TENDER_KEYS.includes(key) || (key === 'amount' && !allowAmount)) {
      throw fail('bad_input', `${label} must not include ${key}`);
    }
  }
  return {
    provider: text(body.provider, `${label}.provider`),
    token: text(body.token, `${label}.token`),
    amount: body.amount === undefined ? null : amountOf(body.amount, `${label}.amount`),
  };
}

/** Read `payment` (one tender for the full total) or `payments` (1 to 3 tenders); never both. */
export function parseTenderRequests(body: Record<string, unknown>): TenderRequest[] {
  const hasOne = body.payment !== undefined;
  const hasMany = body.payments !== undefined;
  if (hasOne && hasMany) throw fail('bad_input', 'send either payment or payments, not both');
  if (hasOne) return [tenderRequest(body.payment, 'payment', false)];
  if (!hasMany) throw fail('bad_input', 'payment or payments is required');
  const list = body.payments;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_TENDERS) {
    throw fail('bad_input', `payments must be a list of 1 to ${MAX_TENDERS} tenders`);
  }
  const requests = list.map((item, index) => tenderRequest(item, `payments[${index}]`, true));
  if (requests.filter((item) => item.amount === null).length > 1) {
    throw fail('bad_input', 'at most one tender may omit amount');
  }
  return requests;
}

/** Give every tender an amount; the amounts must add up exactly to the server total. */
export function splitTenders(requests: Array<Pick<TenderRequest, 'provider' | 'amount'>>, total: string): TenderPlan[] {
  const want = parseMinor(total, 'total');
  let remaining = want;
  for (const [index, request] of requests.entries()) {
    if (request.amount === null) continue;
    const amount = BigInt(request.amount);
    if (amount > remaining) {
      throw fail('bad_input', `payments[${index}].amount is more than the remaining total`, {
        remaining: String(remaining),
      });
    }
    remaining -= amount;
  }
  const open = requests.findIndex((request) => request.amount === null);
  if (open === -1 && remaining !== 0n) {
    throw fail('bad_input', 'the tender amounts must add up to the order total', { total, missing: String(remaining) });
  }
  if (open !== -1 && remaining === 0n) {
    throw fail('bad_input', `payments[${open}] has nothing left to pay`, { total });
  }
  return requests.map((request, tender) => ({
    tender,
    provider: request.provider,
    amount: request.amount ?? String(remaining),
  }));
}

export { tenderKey };

/** Read the plan stored on a checkout attempt; null when none is stored yet. */
export function storedTenders(value: unknown): TenderState[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  return value.map((item, index) => {
    const row = record(item);
    if (row === null || row.tender !== index || typeof row.provider !== 'string' || typeof row.amount !== 'string') {
      throw fail('conflict', 'the stored tender plan is not readable');
    }
    return {
      tender: index,
      provider: row.provider,
      amount: row.amount,
      session_id: typeof row.session_id === 'string' ? row.session_id : null,
      status: typeof row.status === 'string' ? row.status : null,
    };
  });
}

/** True when a stored plan and a retried request describe the same tenders. */
export function samePlan(stored: TenderPlan[], next: TenderPlan[]): boolean {
  return (
    stored.length === next.length &&
    stored.every((item, index) => item.provider === next[index]?.provider && item.amount === next[index]?.amount)
  );
}

const PLACEABLE_ONE = new Set(['authorized', 'captured', 'pending']);
const PLACEABLE_MANY = new Set(['authorized', 'captured']);
const VOIDABLE = new Set(['authorized', 'captured', 'pending']);

/** A single tender may stay pending; with several, every tender must be authorized or captured. */
export function isPlaceable(status: string | null, tenderCount: number): boolean {
  return (tenderCount > 1 ? PLACEABLE_MANY : PLACEABLE_ONE).has(String(status));
}

export type AuthorizeInput = {
  attemptId: string;
  tenders: TenderState[];
  tokens: string[];
  /** Passed to `authorize` unchanged; never stored. */
  payload?: Record<string, string>;
  currency: string;
  mode: string;
  captureMode: CaptureMode;
  save(tenders: TenderState[]): Promise<void>;
  step?(name: string): void;
};

/**
 * A declined answer ends the attempt only when it is a card decline (code `card_declined` or no code). Any other
 * code, such as a signature the provider plugin could not verify, may come from a forged or stale callback.
 */
function endsAttempt(answer: { status: string; code?: string | null }): boolean {
  return (
    answer.status !== 'declined' || answer.code === undefined || answer.code === null || answer.code === 'card_declined'
  );
}

/** True for the error authorizeTenders throws when a decline leaves the attempt open. */
export function isOpenDecline(error: unknown): boolean {
  return (error as { details?: { open?: unknown } | null } | null)?.details?.open === true;
}

function authorizeCall(input: AuthorizeInput, sessionId: string, tender: number): Record<string, Plain> {
  const call: Record<string, Plain> = { session_id: sessionId };
  const token = input.tokens[tender];
  if (token !== undefined && token !== '') call.token = token;
  if (input.payload !== undefined) call.provider_payload = input.payload;
  if (call.token === undefined && call.provider_payload === undefined) call.token = '';
  return call;
}

/**
 * Authorize every tender in order. Each tender gets its own provider key and is never retried
 * automatically. On the first failure every tender already authorized is voided and the failure
 * is thrown with `details.tender`; the caller releases the hold and fails the attempt. A decline
 * that is not a card decline voids nothing and is thrown with `details.open`.
 */
export async function authorizeTenders(sdk: OrdersSdk, input: AuthorizeInput): Promise<TenderState[]> {
  const tenders = input.tenders.map((item) => ({ ...item }));
  const many = tenders.length > 1;
  // Several tenders are authorized only; capture happens after every tender holds funds.
  const captureMode: CaptureMode = many ? 'manual' : input.captureMode;
  for (const current of tenders) {
    if (isPlaceable(current.status, tenders.length)) continue;
    let failure: Error | null = null;
    let open: Error | null = null;
    try {
      if (current.session_id === null) {
        const session = (await sdk.slots.call({
          slot: 'payment',
          handler: 'createSession',
          provider: current.provider,
          input: sessionInput({
            orderId: tenderKey(input.attemptId, current.tender),
            amount: current.amount,
            currency: input.currency,
            mode: input.mode,
            captureMode,
          }),
        })) as { session_id: string };
        current.session_id = String(session.session_id);
        current.status = 'created';
        await input.save(tenders);
        input.step?.('createSession');
      }
      // Retry path: if the provider already holds the funds, finish without authorize again.
      const prior = (await sdk.slots.call({
        slot: 'payment',
        handler: 'getStatus',
        provider: current.provider,
        input: { session_id: current.session_id },
      })) as { status: string };
      let answer: { status: string; code?: string | null } = prior;
      if (!PLACEABLE_ONE.has(prior.status)) {
        answer = (await sdk.slots.call({
          slot: 'payment',
          handler: 'authorize',
          provider: current.provider,
          input: authorizeCall(input, current.session_id, current.tender),
        })) as { status: string; code?: string | null };
        // Crash window: provider holds funds but the attempt row is not updated yet.
        input.step?.('provider');
      }
      const details = { tender: current.tender, status: String(answer.status), code: answer.code ?? null };
      if (!isPlaceable(details.status, tenders.length) && !endsAttempt(answer)) {
        open = fail('card_declined', 'the provider did not accept this payment; the attempt stays open', {
          ...details,
          open: true,
        });
      } else {
        current.status = details.status;
        if (!isPlaceable(current.status, tenders.length)) {
          failure = fail('card_declined', 'payment authorization failed', details);
        }
      }
    } catch (error) {
      if (isKill(error)) throw error;
      failure = error as Error;
    }
    if (open !== null) throw open;
    if (failure !== null) {
      await voidTenders(sdk, { attemptId: input.attemptId, tenders });
      await input.save(tenders);
      throw failure;
    }
    await input.save(tenders);
  }
  return tenders;
}

/**
 * Void every tender that holds or may later hold funds (a pending tender of a failed split too).
 * A failed void is written as a failed `void` ledger row on the attempt and announced with
 * `payment.void_failed` so reconciliation can resolve it later.
 */
export async function voidTenders(sdk: OrdersSdk, input: { attemptId: string; tenders: TenderState[] }): Promise<void> {
  for (const item of input.tenders) {
    if (item.session_id === null || !VOIDABLE.has(String(item.status))) continue;
    const key = tenderKey(input.attemptId, item.tender);
    const claimed = await sdk.data.insert_if_absent({
      table: 'payments',
      key: ['op_key'],
      row: {
        order_id: null,
        attempt_id: input.attemptId,
        tender: item.tender,
        provider: item.provider,
        kind: 'void',
        amount: item.amount,
        status: 'pending',
        provider_ref: item.session_id,
        op_key: `void:${key}`,
      },
    });
    if (!claimed.inserted) {
      item.status = claimed.row.status === 'succeeded' ? 'voided' : 'void_failed';
      continue;
    }
    let status: 'succeeded' | 'failed' = 'succeeded';
    let code: string | null = null;
    try {
      await sdk.slots.call({
        slot: 'payment',
        handler: 'voidPayment',
        provider: item.provider,
        input: { session_id: item.session_id },
      });
      item.status = 'voided';
    } catch (error) {
      status = 'failed';
      code = (error as { code?: string })?.code ?? 'internal_error';
      item.status = 'void_failed';
    }
    await sdk.data.update({
      table: 'payments',
      id: claimed.row.id,
      patch: { status, error_code: code },
      expected_version: claimed.row.version,
    });
    if (status === 'failed') {
      await sdk.events.emit('payment.void_failed', {
        attempt_id: input.attemptId,
        tender: item.tender,
        provider: item.provider,
        code,
      } as Plain);
    }
  }
}
