// Checkout routes. The single-call checkout and the start and complete routes all run the same attempt saga in
// attempt.ts: startAttempt, then completeAttempt with the browser as the source.
import type { Plain, PluginContext } from '#sdk';
import { type CompleteResult, completeAttempt, failureError, loadAttempt, startAttempt, tendersOf } from './attempt.ts';
import { type ConsentRecord, resolveConsent } from './consent.ts';
import { MAX_TENDERS, parseTenderRequests, type TenderRequest } from './tenders.ts';
import type { CheckoutSdk } from './types.ts';

export { setKillAfter } from './types.ts';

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

export const sdkOf = (ctx: PluginContext) => ctx.sdk as unknown as CheckoutSdk;

async function orderAnswer(ctx: PluginContext, orderId: string): Promise<Plain> {
  const order = (await ctx.sdk.data.get({ table: 'orders', id: orderId })) as Record<string, Plain>;
  const lines = await ctx.sdk.data.list({ table: 'order_lines', where: { order_id: orderId }, limit: 200 });
  return {
    status: 201,
    body: {
      ...order,
      lines: lines.items as Plain[],
    },
  };
}

/** A failed or still-open completion as the error the single-call route answers with. */
function completionError(result: Exclude<CompleteResult, { state: 'placed' }>): Error {
  if (result.state === 'open') {
    return fail('card_declined', 'the provider did not accept this payment; the attempt stays open', {
      status: result.status,
      code: result.code,
    });
  }
  return result.cause instanceof Error ? result.cause : failureError(result.code);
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
    consent?: ConsentRecord | null;
  },
): Promise<Plain> {
  const attemptId = textOf(input.attempt_id, 'attempt_id');
  const cartId = textOf(input.cart_id, 'cart_id');
  const requests = input.payments;
  if (!Array.isArray(requests) || requests.length < 1 || requests.length > MAX_TENDERS) {
    throw fail('bad_input', `payments must be a list of 1 to ${MAX_TENDERS} tenders`);
  }
  const sdk = sdkOf(ctx);
  await startAttempt(sdk, {
    attempt_id: attemptId,
    cart_id: cartId,
    payments: requests.map((item) => ({ provider: item.provider, amount: item.amount })),
    consent: input.consent ?? null,
  });
  const result = await completeAttempt(sdk, {
    attempt_id: attemptId,
    source: 'browser',
    tokens: requests.map((item) => item.token),
  });
  if (result.state !== 'placed') throw completionError(result);
  return orderAnswer(ctx, result.order_id);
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

function idempotencyKey(request: Record<string, Plain>): string {
  const key = headersOf(request)['idempotency-key'];
  if (!key) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
  return key;
}

/** Shared body and header parse for staff and store checkout routes. */
export async function handleCheckout(
  request: Record<string, Plain>,
  ctx: PluginContext,
  options: { consent: boolean } = { consent: false },
): Promise<Plain> {
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(
    body,
    options.consent ? ['cart_id', 'payment', 'payments', 'consent'] : ['cart_id', 'payment', 'payments'],
    'body',
  );
  const cartId = textOf(body.cart_id, 'cart_id');
  const payments = parseTenderRequests(body);
  const attemptId = idempotencyKey(request);
  const consent = options.consent ? await resolveConsent(sdkOf(ctx), attemptId, body.consent) : null;

  return runCheckout(ctx, {
    attempt_id: attemptId,
    cart_id: cartId,
    payments,
    consent,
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

/** `POST /store/checkout/start`: one tender; the Idempotency-Key is the attempt id. */
export async function handleStart(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['cart_id', 'payment', 'consent'], 'body');
  const cartId = textOf(body.cart_id, 'cart_id');
  const payment = asRecord(body.payment);
  if (payment === null) throw fail('bad_input', 'payment must be an object with a provider');
  onlyKeys(payment, ['provider'], 'payment');
  const provider = textOf(payment.provider, 'payment.provider');
  const attemptId = idempotencyKey(request);
  const sdk = sdkOf(ctx);
  const consent = await resolveConsent(sdk, attemptId, body.consent);
  const attempt = await startAttempt(sdk, {
    attempt_id: attemptId,
    cart_id: cartId,
    payments: [{ provider, amount: null }],
    consent,
  });
  return {
    status: 201,
    body: {
      attempt_id: attemptId,
      state: String(attempt.state),
      client: (attempt.client ?? null) as Plain,
      amount: (attempt.amount ?? null) as Plain,
      currency: (attempt.currency ?? null) as Plain,
    },
  };
}

/** `POST /store/checkout/complete`: body `{ attempt_id, payment: { token?, provider_payload? } }`. */
export async function handleComplete(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['attempt_id', 'payment'], 'body');
  const attemptId = textOf(body.attempt_id, 'attempt_id');
  const payment = asRecord(body.payment);
  if (payment === null) throw fail('bad_input', 'payment must be an object');
  onlyKeys(payment, ['token', 'provider_payload'], 'payment');
  const token = payment.token === undefined ? undefined : textOf(payment.token, 'payment.token');
  let providerPayload: Record<string, string> | undefined;
  if (payment.provider_payload !== undefined) {
    const raw = asRecord(payment.provider_payload);
    if (raw === null) throw fail('bad_input', 'payment.provider_payload must be an object of strings');
    providerPayload = raw as Record<string, string>;
  }
  if (token === undefined && providerPayload === undefined) {
    throw fail('bad_input', 'payment needs a token or a provider_payload');
  }
  idempotencyKey(request);
  const sdk = sdkOf(ctx);
  if (tendersOf(await loadAttempt(sdk, attemptId)).length !== 1) {
    throw fail('bad_input', 'an attempt with several tenders completes through the single checkout route');
  }
  const result = await completeAttempt(sdk, {
    attempt_id: attemptId,
    source: 'browser',
    tokens: token === undefined ? [] : [token],
    ...(providerPayload === undefined ? {} : { provider_payload: providerPayload }),
  });
  if (result.state === 'placed') return publicCheckoutBody(await orderAnswer(ctx, result.order_id));
  if (result.state === 'open') {
    return {
      status: 202,
      body: {
        attempt_id: attemptId,
        state: 'session_open',
        status: result.status,
        code: result.code,
        redirect_url: result.redirect_url,
      },
    };
  }
  throw completionError(result);
}
