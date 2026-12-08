export const CART_ID_COOKIE = 'cart_id';
export const CART_TOKEN_COOKIE = 'cart_token';
export const CART_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // matches the anonymous cart retention default

// The id is a UUID. The token is standard base64 of 32 bytes, so it holds + / and =.
// VERIFY: the token alphabet against a real createCart answer; widen only if a real value fails.
const ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9+/_=-]{16,128}$/;

export type CookieOptions = { httpOnly: boolean; sameSite: 'lax'; path: string; maxAge: number; secure: boolean };
export type CookieReader = { get(name: string): { value: string } | undefined };
export type CookieStore = CookieReader & { set(name: string, value: string, options: CookieOptions): void };
export type CartPair = { id: string; token: string };

export function readCartCookies(store: CookieReader): CartPair | null {
  const id = store.get(CART_ID_COOKIE)?.value ?? '';
  const token = store.get(CART_TOKEN_COOKIE)?.value ?? '';
  return ID_PATTERN.test(id) && TOKEN_PATTERN.test(token) ? { id, token } : null;
}

export function cookieOptions(siteUrl: string, maxAge = CART_MAX_AGE_SECONDS): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', path: '/', maxAge, secure: new URL(siteUrl).protocol === 'https:' };
}

export function writeCartCookies(store: CookieStore, pair: CartPair, siteUrl: string): void {
  store.set(CART_ID_COOKIE, pair.id, cookieOptions(siteUrl));
  store.set(CART_TOKEN_COOKIE, pair.token, cookieOptions(siteUrl));
}

export function clearCartCookies(store: CookieStore, siteUrl: string): void {
  store.set(CART_ID_COOKIE, '', cookieOptions(siteUrl, 0));
  store.set(CART_TOKEN_COOKIE, '', cookieOptions(siteUrl, 0));
}
