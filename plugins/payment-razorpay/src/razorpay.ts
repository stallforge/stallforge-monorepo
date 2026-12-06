// The only file that builds Razorpay requests and reads Razorpay answers. The host fills the authorization header
// from the secret setting `api_basic`; the plugin never sees a secret. Request bodies are JSON with `amount` as an
// integer, which the host allows only because the manifest names api.razorpay.com as its integer amount host.
// Answers are read as text and converted here, because the host refuses a numeric amount in a JSON answer.
import type { Plain, PluginContext } from '#sdk';

export type Ctx = PluginContext;
export type Row = { id: string; version: number } & Record<string, Plain>;

const BASE = 'https://api.razorpay.com';
const TIMEOUT_MS = 10_000;

export const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'internal_error';
}

export const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const col = (row: Row, key: string): string => text(row[key]);

type Json = Record<string, unknown>;
type Answer = { status: number; json: Json | null };

function record(value: unknown): Json | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}

/** An amount from a Razorpay answer (an integer, or a digit string) as a digit string; '' when it is neither. */
export function minorOf(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(value)) return value;
  return '';
}

/** A platform amount (a digit string of minor units) as the JSON integer Razorpay takes. */
function integerOf(amount: string): number {
  const value = Number(amount);
  if (!/^[1-9][0-9]{0,15}$/.test(amount) || !Number.isSafeInteger(value)) {
    throw fail('bad_input', 'amount is not a whole number of minor units Razorpay can take');
  }
  return value;
}

function parse(body: string): Json | null {
  try {
    return record(JSON.parse(body));
  } catch {
    // An answer that is not JSON is reported by the caller as unusable.
    return null;
  }
}

async function request(
  ctx: Ctx,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, string | number>,
  extraHeaders: Record<string, string> = {},
): Promise<Answer> {
  const headers: Record<string, string> = {
    Authorization: 'Basic {{secret.api_basic}}',
    Accept: 'application/json',
    ...extraHeaders,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let result: Awaited<ReturnType<Ctx['sdk']['network']['fetch']>>;
  try {
    result = await ctx.sdk.network.fetch(`${BASE}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      timeout_ms: TIMEOUT_MS,
      response: 'text',
    });
  } catch (error) {
    const code = codeOf(error);
    if (code === 'network_failed' || code === 'network_timeout') throw fail('unavailable', 'Razorpay did not answer');
    throw error;
  }
  return { status: result.status, json: parse(result.body_text) };
}

// An HTTP failure as a plain error. Razorpay's own description is never copied into the message.
function failure(answer: Answer) {
  if (answer.status === 401 || answer.status === 403) return fail('not_configured', 'Razorpay refused the credentials');
  if (answer.status === 404) return fail('not_found', 'Razorpay does not know this object');
  if (answer.status === 409 || answer.status === 429 || answer.status >= 500) {
    return fail('unavailable', 'Razorpay is busy or not available; try again');
  }
  return fail('bad_input', 'Razorpay refused the request');
}

function description(answer: Answer): string {
  return text(record(answer.json?.error)?.description);
}

export type RzpPayment = {
  id: string;
  order_id: string;
  amount: string;
  currency: string;
  status: string;
  amount_refunded: string;
};

function readPayment(json: Json | null): RzpPayment {
  const payment = {
    id: text(json?.id),
    order_id: text(json?.order_id),
    amount: minorOf(json?.amount),
    currency: text(json?.currency),
    status: text(json?.status),
    amount_refunded: minorOf(json?.amount_refunded ?? 0),
  };
  if (payment.id === '' || payment.amount === '' || payment.currency === '' || payment.status === '') {
    throw fail('unavailable', 'Razorpay answered with a payment this plugin cannot read');
  }
  return payment;
}

/** `POST /v1/orders`. The receipt is unique at Razorpay; a repeated one is answered as a conflict. */
export async function createOrder(ctx: Ctx, input: { amount: string; currency: string; receipt: string }) {
  const answer = await request(ctx, 'POST', '/v1/orders', {
    amount: integerOf(input.amount),
    currency: input.currency,
    receipt: input.receipt,
  });
  if (answer.status !== 200) {
    if (answer.status === 400 && /duplicate request/i.test(description(answer))) {
      throw fail('conflict', 'Razorpay already has an order for this receipt');
    }
    throw failure(answer);
  }
  const id = text(answer.json?.id);
  if (id === '' || minorOf(answer.json?.amount) !== input.amount) {
    throw fail('unavailable', 'Razorpay answered with an order this plugin cannot read');
  }
  return { id };
}

/** `GET /v1/payments/{id}`. */
export async function fetchPayment(ctx: Ctx, paymentId: string): Promise<RzpPayment> {
  const answer = await request(ctx, 'GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
  if (answer.status !== 200) throw failure(answer);
  return readPayment(answer.json);
}

/** `POST /v1/payments/{id}/capture` with the whole authorized amount. A payment no longer authorized is bad_input. */
export async function capturePayment(ctx: Ctx, paymentId: string, amount: string, currency: string) {
  const answer = await request(ctx, 'POST', `/v1/payments/${encodeURIComponent(paymentId)}/capture`, {
    amount: integerOf(amount),
    currency,
  });
  if (answer.status !== 200) throw failure(answer);
  return readPayment(answer.json);
}

/**
 * `POST /v1/payments/{id}/refund`. The `X-Refund-Idempotency` header makes Razorpay answer a repeat with the first
 * refund; a retry must send the same key and the same body.
 */
export async function refundPayment(ctx: Ctx, paymentId: string, amount: string, idempotencyKey: string) {
  const answer = await request(
    ctx,
    'POST',
    `/v1/payments/${encodeURIComponent(paymentId)}/refund`,
    { amount: integerOf(amount) },
    { 'X-Refund-Idempotency': idempotencyKey },
  );
  if (answer.status !== 200) {
    if (answer.status === 400 && /greater than amount captured/i.test(description(answer))) {
      throw fail('refund_rejected', 'Razorpay refused a refund above the captured amount');
    }
    throw failure(answer);
  }
  const id = text(answer.json?.id);
  if (id === '') throw fail('unavailable', 'Razorpay answered with a refund this plugin cannot read');
  return { id };
}

/** Razorpay's idempotency key (10 or more of A-Z a-z 0-9 _ -) for a refund key: a UUID-shaped SHA-256 prefix. */
export async function refundIdempotencyKey(ctx: Ctx, refundKey: string): Promise<string> {
  const hex = await ctx.sdk.crypto.sha256({ data_text: refundKey });
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
