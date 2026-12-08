import { readSessionToken } from '@stallforge/storefront-client';
import { accountCookie, type SessionOutcome, withSession } from './account-session.ts';
import { type CookieStore, readCartCookies, writeCartCookies } from './cart-session.ts';
import { type Described, describeError } from './errors.ts';

if (typeof window !== 'undefined') throw new Error('lib/account.ts runs on the server only');

// VERIFY: the exported client type name; ReturnType keeps this independent of it.
type Client = ReturnType<typeof import('@stallforge/storefront-client').createStorefrontClient>;
export type AccountDeps = { client: Client; cookies: CookieStore; siteUrl: string };
type Refusal = { ok: false; status: number; error?: { code?: string; details?: { reason?: string } | null } | null };

// Copied from the host password policy (min 12, max 128 code points after NFKC). A test holds the same numbers as a fixture.
export const PASSWORD_RULE = { min: 12, max: 128 } as const;
export const passwordRuleText = (): string =>
  `Use ${PASSWORD_RULE.min} to ${PASSWORD_RULE.max} characters. Spaces are allowed.`;

const reasonOf = (result: Refusal): string | null => {
  const reason = result.error?.details?.reason;
  return typeof reason === 'string' ? reason : null;
};

export type SignInKey = 'sign_in_failed' | 'email_not_verified' | 'rate_limited' | 'unavailable';
/** One key for every 401 whatever the reason, so a wrong password, an unknown email and a lockout read the same. */
export function signInOutcome(result: Refusal): SignInKey {
  if (result.status === 401) return 'sign_in_failed';
  if (result.status === 403 && reasonOf(result) === 'email_not_verified') return 'email_not_verified';
  if (result.status === 429) return 'rate_limited';
  return 'unavailable';
}

export type RegisterKey = 'check_email' | 'check_details' | 'rate_limited' | 'unavailable';
export function registerOutcome(result: { ok: boolean; status: number }): RegisterKey {
  if (result.ok && result.status === 202) return 'check_email';
  if (result.status === 400) return 'check_details'; // password rule or email format; says nothing about any account
  if (result.status === 429) return 'rate_limited';
  return 'unavailable';
}

export type ResetRequestKey = 'sent' | 'failed';
export const resetRequestOutcome = (result: { ok: boolean; status: number }): ResetRequestKey =>
  result.ok && result.status === 202 ? 'sent' : 'failed';

export type TokenKey = 'done' | 'used' | 'expired' | 'password_rule' | 'rate_limited' | 'unavailable';
const TOKEN_REASONS = new Set(['token_invalid', 'token_expired', 'token_used']);
/** Reset and verify share this. An unknown reason is shown as expired. The host checks the password rule before it spends the token. */
export function tokenOutcome(
  result: { ok: boolean; status: number; error?: Refusal['error'] },
  kind: 'reset' | 'verify',
): TokenKey {
  if (result.ok) return 'done';
  const reason = reasonOf(result as Refusal);
  if (result.status === 429) return 'rate_limited';
  if (result.status >= 500) return 'unavailable';
  if (reason === 'token_used') return 'used';
  if (reason !== null && TOKEN_REASONS.has(reason)) return 'expired';
  if (result.status === 400 && kind === 'reset') return 'password_rule';
  return 'expired';
}

export type SignInResult =
  | { kind: 'signed_in'; merge: 'none' | 'merged' | 'failed' }
  | { kind: 'refused'; key: SignInKey };

/** Signs in, stores the session only in the httpOnly cookie, and carries the guest cart across when one exists. */
export async function signInFlow(deps: AccountDeps, input: { email: string; password: string }): Promise<SignInResult> {
  const pair = readCartCookies(deps.cookies);
  let result: Awaited<ReturnType<Client['signIn']>>;
  try {
    // Generated SignInInput currently shadows the body schema under the same name; cast until the client types split them.
    result = await deps.client.signIn({
      body: {
        email: input.email,
        password: input.password,
        ...(pair ? { guest_cart_id: pair.id } : {}),
      },
      ...(pair ? { cartToken: pair.token } : {}),
    } as never);
  } catch {
    return { kind: 'refused', key: 'unavailable' };
  }
  if (!result.ok) return { kind: 'refused', key: signInOutcome(result) };
  const session = readSessionToken(result.headers);
  if (session === null) return { kind: 'refused', key: 'unavailable' };
  accountCookie.write(deps.cookies, session, deps.siteUrl);

  const body = (result.body ?? {}) as { cart_merge?: string; cart?: { id?: string } };
  if (body.cart_merge === 'failed') return { kind: 'signed_in', merge: 'failed' };
  if (body.cart_merge === 'merged' && pair !== null && typeof body.cart?.id === 'string') {
    // The merged cart is a new row that keeps the guest cart's token hash, so the token stays and only the id changes.
    writeCartCookies(deps.cookies, { id: body.cart.id, token: pair.token }, deps.siteUrl);
    return { kind: 'signed_in', merge: 'merged' };
  }
  return { kind: 'signed_in', merge: 'none' };
}

/** Clears the cookie whatever the server answered. */
export async function signOutFlow(deps: AccountDeps): Promise<void> {
  const token = accountCookie.read(deps.cookies);
  try {
    if (token !== null) await deps.client.signOut({ customerSession: token });
  } catch {
    // The cookie is cleared below either way; the host session expires on its own.
  }
  accountCookie.clear(deps.cookies, deps.siteUrl);
}

export async function registerFlow(
  deps: AccountDeps,
  input: { email: string; password: string; first_name?: string; last_name?: string; marketing_opt_in?: boolean },
): Promise<RegisterKey> {
  try {
    return registerOutcome(await deps.client.registerCustomer({ body: input, idempotencyKey: crypto.randomUUID() }));
  } catch {
    return 'unavailable';
  }
}

export async function forgotFlow(deps: AccountDeps, email: string): Promise<ResetRequestKey> {
  try {
    return resetRequestOutcome(await deps.client.requestPasswordReset({ body: { email } }));
  } catch {
    return 'failed';
  }
}

export async function resetFlow(deps: AccountDeps, token: string, password: string): Promise<TokenKey> {
  try {
    return tokenOutcome(await deps.client.resetPassword({ body: { token, password } }), 'reset');
  } catch {
    return 'unavailable';
  }
}

export async function verifyFlow(deps: AccountDeps, token: string): Promise<TokenKey> {
  try {
    return tokenOutcome(await deps.client.verifyEmail({ body: { token } }), 'verify');
  } catch {
    return 'unavailable';
  }
}

// Signed-in reads and writes. Each returns SessionOutcome, so a caller handles signed_out in one place.
const key = (): string => crypto.randomUUID();
export const getMe = (deps: AccountDeps) => withSession(deps, (token) => deps.client.getMe({ customerSession: token }));
export const updateMe = (
  deps: AccountDeps,
  patch: { first_name?: string; last_name?: string; phone?: string | null; marketing_opt_in?: boolean },
) => withSession(deps, (token) => deps.client.updateMe({ body: patch, idempotencyKey: key(), customerSession: token }));
export const listAddresses = (deps: AccountDeps) =>
  withSession(deps, (token) => deps.client.listAddresses({ customerSession: token }));
export const createAddress = (deps: AccountDeps, address: Record<string, unknown>) =>
  withSession(deps, (token) =>
    deps.client.createAddress({
      body: address as never,
      idempotencyKey: key(),
      customerSession: token,
    }),
  );
export const updateAddress = (deps: AccountDeps, id: string, address: Record<string, unknown>) =>
  withSession(deps, (token) =>
    deps.client.updateAddress({
      id,
      body: address as never,
      idempotencyKey: key(),
      customerSession: token,
    }),
  );
export const deleteAddress = (deps: AccountDeps, id: string) =>
  withSession(deps, (token) => deps.client.deleteAddress({ id, idempotencyKey: key(), customerSession: token }));
export const listOrders = (deps: AccountDeps, cursor: string | null) =>
  withSession(deps, (token) =>
    deps.client.listMyOrders({ limit: 10, ...(cursor ? { cursor } : {}), customerSession: token }),
  );
export const getOrder = (deps: AccountDeps, id: string) =>
  withSession(deps, (token) => deps.client.getMyOrder({ id, customerSession: token }));
export const sendVerification = (deps: AccountDeps) =>
  withSession(deps, (token) => deps.client.requestEmailVerification({ customerSession: token }));
export const claimOrders = (deps: AccountDeps) =>
  withSession(deps, (token) => deps.client.claimGuestOrders({ idempotencyKey: key(), customerSession: token }));

export type DeletionResult =
  | { kind: 'received' }
  | { kind: 'failed' }
  | { kind: 'blocked' }
  | { kind: 'signed_out' }
  | { kind: 'unavailable' };
/** The answer carries no date, so the page shows the received line only. A wrong password is the generic failure and keeps the session. */
export async function requestDeletionFlow(deps: AccountDeps, password: string): Promise<DeletionResult> {
  const idem = key();
  const outcome = await withSession(deps, (token) =>
    deps.client.requestDeletion({
      body: { password },
      'Idempotency-Key': idem,
      idempotencyKey: idem,
      customerSession: token,
    }),
  );
  if (outcome.kind !== 'answer') return outcome;
  const { result } = outcome;
  if (result.ok) return { kind: 'received' };
  if (result.status === 401) return { kind: 'failed' };
  if (result.status === 403 || Number(result.status) === 409) return { kind: 'blocked' };
  return { kind: 'unavailable' };
}

export type ExportResult = { kind: 'bundle'; body: string } | { kind: 'signed_out' } | { kind: 'unavailable' };
/** The bundle is passed through as the server serialised it: parsed once to prove it is JSON, then written back unchanged. */
export async function exportFlow(deps: AccountDeps): Promise<ExportResult> {
  const idem = key();
  const outcome = await withSession(deps, (token) =>
    deps.client.exportMyData({
      'Idempotency-Key': idem,
      idempotencyKey: idem,
      customerSession: token,
    }),
  );
  if (outcome.kind !== 'answer') return outcome;
  return outcome.result.ok ? { kind: 'bundle', body: JSON.stringify(outcome.result.body) } : { kind: 'unavailable' };
}

export type LookupResult =
  | { kind: 'found'; order: unknown }
  | { kind: 'not_found' }
  | { kind: 'rate_limited' }
  | { kind: 'failed' };
export async function lookupFlow(deps: AccountDeps, input: { number: string; email: string }): Promise<LookupResult> {
  try {
    const result = await deps.client.lookupOrder({ body: input });
    if (result.ok) return { kind: 'found', order: result.body }; // VERIFY: the answer shape; pass it through orderView from order-view.ts
    const described: Described = describeError(result);
    if (described.key === 'rate_limited') return { kind: 'rate_limited' };
    return described.key === 'not_found' || result.status === 404 ? { kind: 'not_found' } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

export type { SessionOutcome };
