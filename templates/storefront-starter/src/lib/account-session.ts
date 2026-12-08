import type { CookieOptions, CookieReader, CookieStore } from './cart-session.ts';

export const ACCOUNT_COOKIE = 'account_session';
export const ACCOUNT_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // VERIFY: the host session lifetime; the cookie may not outlive the server session

// The host issues sfc_<base64url>.<base64url>, which holds underscores, so the pattern in the task text (no underscore) would reject every real session.
// It is wider than the issued shape so a format change fails closed in the test, not in production.
const VALUE = /^[A-Za-z0-9._~%+=_-]{16,512}$/;

export function accountOptions(siteUrl: string, maxAge = ACCOUNT_MAX_AGE_SECONDS): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', path: '/', maxAge, secure: new URL(siteUrl).protocol === 'https:' };
}

export const accountCookie = {
  read(store: CookieReader): string | null {
    const value = store.get(ACCOUNT_COOKIE)?.value ?? '';
    return VALUE.test(value) ? value : null;
  },
  write(store: CookieStore, value: string, siteUrl: string): void {
    store.set(ACCOUNT_COOKIE, value, accountOptions(siteUrl));
  },
  clear(store: CookieStore, siteUrl: string): void {
    store.set(ACCOUNT_COOKIE, '', accountOptions(siteUrl, 0));
  },
};

type Answer = { ok: boolean; status: number; error?: { details?: { reason?: string } | null } | null };
export type SessionOutcome<T> = { kind: 'signed_out' } | { kind: 'unavailable' } | { kind: 'answer'; result: T };

/** A 401 with reason invalid_credentials is a wrong password on a signed-in call (deletion), not an expired session. */
export function isSessionExpired(result: Answer): boolean {
  return !result.ok && result.status === 401 && result.error?.details?.reason !== 'invalid_credentials';
}

export async function withSession<T extends Answer>(
  deps: { cookies: CookieStore; siteUrl: string },
  call: (token: string) => Promise<T>,
): Promise<SessionOutcome<T>> {
  const token = accountCookie.read(deps.cookies);
  if (token === null) return { kind: 'signed_out' };
  let result: T;
  try {
    result = await call(token);
  } catch {
    return { kind: 'unavailable' };
  }
  if (isSessionExpired(result)) {
    try {
      accountCookie.clear(deps.cookies, deps.siteUrl);
    } catch {
      // Next refuses cookie writes while a page renders; the sign-in redirect carries expired=1 and the next action clears it.
    }
    return { kind: 'signed_out' };
  }
  return { kind: 'answer', result };
}
