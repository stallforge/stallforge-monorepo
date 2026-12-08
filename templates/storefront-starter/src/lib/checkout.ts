import { type CookieStore, clearCartCookies, cookieOptions, readCartCookies } from './cart-session.ts';
import { buildConsent, orderingAllowed, type Policy, readPolicy } from './consent.ts';
import { loadPaymentOrigins, type OriginsResult } from './payment-origins.ts';

export type AttemptRecord = { cartId: string; key: string; polls: number; ended: boolean };
const RECORD = /^([A-Za-z0-9_-]{16,128})\.([A-Za-z0-9-]{16,64})\.([0-9]{1,3})\.([oe])$/;

export const serializeAttempt = (r: AttemptRecord) => `${r.cartId}.${r.key}.${r.polls}.${r.ended ? 'e' : 'o'}`;

export function parseAttempt(value: string | undefined): AttemptRecord | null {
  const m = value === undefined ? null : RECORD.exec(value);
  return m === null ? null : { cartId: m[1], key: m[2], polls: Number(m[3]), ended: m[4] === 'e' };
}

/** Reuse the stored key while the cart is unchanged and the attempt has not ended; otherwise take the offered key or mint one. */
export function nextAttemptKey(
  existing: AttemptRecord | null,
  cartId: string,
  offered?: string,
): { key: string; polls: number } {
  if (existing !== null && existing.cartId === cartId && !existing.ended) {
    return { key: existing.key, polls: existing.polls };
  }
  const usable = offered !== undefined && /^[A-Za-z0-9-]{16,64}$/.test(offered) && offered !== existing?.key;
  return { key: usable ? offered : crypto.randomUUID(), polls: 0 };
}

/** The route needs a key header for complete but reads only its presence; one key per completion purpose avoids a stored 202 replay. */
export const completeKey = (attemptId: string, polls: number) => `${attemptId}:c${polls}`;

type Failed = {
  ok: false;
  status: number;
  error?: { code?: string; request_id?: string; details?: Record<string, unknown> | null };
};
type Answer = { ok: true; status: number; body: Record<string, unknown> } | Failed;

export type StartKind =
  | {
      kind: 'ready';
      attempt: {
        attempt_id: string;
        state: string;
        client: Record<string, unknown> | null;
        amount: string;
        currency: string;
      };
    }
  | { kind: 'policy_changed'; version: string }
  | { kind: 'terms_required' }
  | { kind: 'conflict' }
  | { kind: 'changed'; details: { reason: string | null } }
  | { kind: 'in_flight' }
  | { kind: 'rate_limited' }
  | { kind: 'unavailable' }
  | { kind: 'error'; requestId: string | null };

export function classifyStart(result: Answer): StartKind {
  if (result.ok) {
    const body = result.body;
    return {
      kind: 'ready',
      attempt: {
        attempt_id: String(body.attempt_id ?? ''),
        state: String(body.state ?? ''),
        client:
          body.client === null || (typeof body.client === 'object' && !Array.isArray(body.client))
            ? (body.client as Record<string, unknown> | null)
            : null,
        amount: String(body.amount ?? ''),
        currency: String(body.currency ?? ''),
      },
    };
  }
  const code = result.error?.code;
  const reason = typeof result.error?.details?.reason === 'string' ? result.error.details.reason : null;
  const requestId = result.error?.request_id ?? null;
  if (reason === 'policy_changed') {
    return { kind: 'policy_changed', version: String(result.error?.details?.policy_version ?? '') };
  }
  if (reason === 'consent_required' || reason === 'terms_not_accepted') return { kind: 'terms_required' };
  if (code === 'idempotency_in_flight') return { kind: 'in_flight' };
  if (result.status === 429) return { kind: 'rate_limited' };
  if (result.status === 503) return { kind: 'unavailable' };
  if (
    code === 'conflict' &&
    (reason === 'hold_expired' || reason === 'amount_mismatch' || result.error?.details?.variant_id !== undefined)
  ) {
    return { kind: 'changed', details: { reason } };
  }
  if (code === 'conflict') return { kind: 'conflict' };
  return { kind: 'error', requestId };
}

export type CompleteKind =
  | { kind: 'placed'; order: Record<string, string> }
  | { kind: 'pending'; state: string; status: string; code: string; redirectUrl: string | null }
  | { kind: 'declined' }
  | { kind: 'changed'; details: { reason: string | null } }
  | { kind: 'in_flight' }
  | { kind: 'error'; requestId: string | null };

export function classifyComplete(result: Answer): CompleteKind {
  if (result.ok && result.status === 202) {
    const b = result.body;
    return {
      kind: 'pending',
      state: String(b.state ?? ''),
      status: String(b.status ?? ''),
      code: String(b.code ?? ''),
      redirectUrl: typeof b.redirect_url === 'string' ? b.redirect_url : null,
    };
  }
  if (result.ok) {
    const order: Record<string, string> = {};
    for (const [key, value] of Object.entries(result.body)) {
      if (value === null || value === undefined) continue;
      order[key] = String(value);
    }
    return { kind: 'placed', order };
  }
  const code = result.error?.code;
  const reason = typeof result.error?.details?.reason === 'string' ? result.error.details.reason : null;
  if (code === 'card_declined') return { kind: 'declined' };
  if (code === 'idempotency_in_flight') return { kind: 'in_flight' };
  if (code === 'conflict' && (reason === 'hold_expired' || reason === 'amount_mismatch')) {
    return { kind: 'changed', details: { reason } };
  }
  return { kind: 'error', requestId: result.error?.request_id ?? null };
}

/** A provider-supplied redirect is followed only when its origin is a declared frame or script origin. */
export function safeRedirectUrl(value: unknown, allowed: { frame_src: string[]; script_src: string[] }): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
    return [...allowed.frame_src, ...allowed.script_src].includes(url.origin) ? url.href : null;
  } catch {
    return null;
  }
}

export type FlowDeps = {
  // Method syntax keeps parameter checking bivariant so the generated client and test stubs both fit.
  client: {
    getCheckoutPolicy(input?: object): Promise<Answer>;
    startCheckout(input?: object): Promise<Answer>;
    completeCheckout(input?: object): Promise<Answer>;
    getPaymentOrigins?(input?: object): Promise<{ ok: boolean; body?: unknown }>;
  };
  cookies: CookieStore;
  siteUrl: string;
  provider: string;
  nodeEnv: string | undefined;
  origins: () => Promise<OriginsResult>;
};

export type PlaceInput = {
  termsChecked: boolean;
  marketingChecked: boolean;
  offeredKey?: string;
  seenVersion?: string;
};

export type PlaceOutcome =
  | { kind: 'ready'; attemptId: string; provider: string; client: Record<string, unknown> | null }
  | { kind: 'blocked'; reason: 'origins_error' | 'policy_not_set' | 'policy_error' | 'empty_cart' }
  | { kind: 'terms_required' }
  | { kind: 'policy_changed'; version: string; termsUrl: string; privacyUrl: string }
  | Exclude<StartKind, { kind: 'ready' } | { kind: 'policy_changed' } | { kind: 'terms_required' }>;

const writeAttempt = (deps: FlowDeps, record: AttemptRecord) =>
  deps.cookies.set('checkout_attempt', serializeAttempt(record), cookieOptions(deps.siteUrl, 86_400));

export async function startFlow(deps: FlowDeps, input: PlaceInput): Promise<PlaceOutcome> {
  const pair = readCartCookies(deps.cookies);
  if (pair === null) return { kind: 'blocked', reason: 'empty_cart' };
  const origins = await deps.origins();
  if (!origins.ok) return { kind: 'blocked', reason: 'origins_error' };
  const policyAnswer = await deps.client.getCheckoutPolicy({}).catch(() => null);
  const policy: Policy | null = policyAnswer?.ok ? readPolicy(policyAnswer.body) : null;
  if (policy === null) return { kind: 'blocked', reason: 'policy_error' };
  const allowed = orderingAllowed({ policy, nodeEnv: deps.nodeEnv });
  if (!allowed.allowed) return { kind: 'blocked', reason: allowed.reason };
  const consent = buildConsent({
    policy: { ...policy, policy_version: input.seenVersion || policy.policy_version },
    termsChecked: input.termsChecked,
    marketingChecked: input.marketingChecked,
  });
  if (consent !== undefined && 'error' in consent) return { kind: 'terms_required' };

  const existing = parseAttempt(deps.cookies.get('checkout_attempt')?.value);
  const { key, polls } = nextAttemptKey(existing, pair.id, input.offeredKey);
  writeAttempt(deps, { cartId: pair.id, key, polls, ended: false });

  const result = await deps.client
    .startCheckout({
      cartToken: pair.token,
      idempotencyKey: key,
      body: {
        cart_id: pair.id,
        payment: { provider: deps.provider },
        ...(consent ? { consent } : {}),
      },
    })
    .catch(() => null);
  if (result === null) return { kind: 'error', requestId: null };
  const classified = classifyStart(result);
  if (classified.kind === 'ready') {
    return {
      kind: 'ready',
      attemptId: classified.attempt.attempt_id,
      provider: deps.provider,
      client: classified.attempt.client,
    };
  }
  if (classified.kind !== 'in_flight' && classified.kind !== 'rate_limited' && classified.kind !== 'unavailable') {
    writeAttempt(deps, { cartId: pair.id, key, polls, ended: true });
  }
  if (classified.kind === 'policy_changed') {
    return { ...classified, termsUrl: policy.terms_url, privacyUrl: policy.privacy_url };
  }
  return classified;
}

export type Proof = { token?: string; provider_payload?: Record<string, string> };
const PROOF_CAP = 3072;

function readStoredProof(store: { get(name: string): { value: string } | undefined }): Proof | null {
  const text = store.get('checkout_proof')?.value ?? '';
  if (text === '' || text.length > PROOF_CAP) return null;
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (typeof value.token === 'string') return { token: value.token };
    const payload = value.provider_payload as Record<string, unknown> | undefined;
    if (payload && Object.values(payload).every((entry) => typeof entry === 'string')) {
      return { provider_payload: payload as Record<string, string> };
    }
  } catch {
    // A damaged cookie is the same as no cookie.
  }
  return null;
}

export async function finishFlow(
  deps: FlowDeps,
  proof: Proof | null,
  options: { checkStatus?: boolean; email?: string } = {},
): Promise<CompleteKind | { kind: 'no_attempt' }> {
  const pair = readCartCookies(deps.cookies);
  const record = parseAttempt(deps.cookies.get('checkout_attempt')?.value);
  if (pair === null || record === null || record.cartId !== pair.id) return { kind: 'no_attempt' };
  const body = proof ?? readStoredProof(deps.cookies);
  if (body === null) return { kind: 'no_attempt' };
  const polls = options.checkStatus ? record.polls + 1 : record.polls;
  deps.cookies.set('checkout_attempt', serializeAttempt({ ...record, polls }), cookieOptions(deps.siteUrl, 86_400));

  const result = await deps.client
    .completeCheckout({
      cartToken: pair.token,
      idempotencyKey: completeKey(record.key, polls),
      body: { attempt_id: record.key, payment: body },
    })
    .catch(() => null);
  if (result === null) return { kind: 'error', requestId: null };
  const classified = classifyComplete(result);

  if (classified.kind === 'pending') {
    const text = JSON.stringify(body);
    if (text.length <= PROOF_CAP) {
      deps.cookies.set('checkout_proof', text, cookieOptions(deps.siteUrl, 3_600));
    }
    return classified;
  }
  if (classified.kind === 'in_flight' || classified.kind === 'error') return classified;

  deps.cookies.set('checkout_proof', '', cookieOptions(deps.siteUrl, 0));
  if (classified.kind === 'placed') {
    deps.cookies.set(
      'last_order',
      `${encodeURIComponent(classified.order.number)}:${encodeURIComponent(options.email ?? '')}`,
      cookieOptions(deps.siteUrl, 3_600),
    );
    clearCartCookies(deps.cookies, deps.siteUrl);
    deps.cookies.set('checkout_attempt', '', cookieOptions(deps.siteUrl, 0));
  } else {
    deps.cookies.set(
      'checkout_attempt',
      serializeAttempt({ ...record, polls, ended: true }),
      cookieOptions(deps.siteUrl, 86_400),
    );
  }
  return classified;
}

export { loadPaymentOrigins };
