import type { Cart } from '#storefront-client';
import {
  type CartPair,
  type CookieStore,
  clearCartCookies,
  readCartCookies,
  writeCartCookies,
} from './cart-session.ts';
import { type Described, describeError, describePromotion, describeThrown } from './errors.ts';

if (typeof window !== 'undefined') throw new Error('lib/cart.ts runs on the server only');

type Client = ReturnType<typeof import('#storefront-client').createStorefrontClient>;
export type CartDeps = { client: Client; cookies: CookieStore; siteUrl: string; currency: string };
export type CartView = Cart;
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: Described };

const fail = (error: Described): { ok: false; error: Described } => ({ ok: false, error });

const withToken = (pair: CartPair) => ({
  id: pair.id,
  cartToken: pair.token,
  'X-Cart-Token': pair.token,
});

/** The cart token leaves this file only inside request headers. Nothing returned here carries it. */
export async function ensureCart(deps: CartDeps, country: string): Promise<Outcome<CartPair>> {
  const existing = readCartCookies(deps.cookies);
  if (existing !== null) return { ok: true, value: existing };
  try {
    const created = await deps.client.createCart({
      body: { currency: deps.currency, country },
    });
    if (!created.ok) return fail(describeError(created));
    const token = created.headers.get('x-cart-token');
    const id = created.body.id;
    if (typeof id !== 'string' || token === null || token === '') {
      return fail({ key: 'unknown', requestId: null });
    }
    const pair = { id, token };
    writeCartCookies(deps.cookies, pair, deps.siteUrl);
    return { ok: true, value: pair };
  } catch {
    return fail(describeThrown());
  }
}

/** Returns the cart or null. A 404 clears the cookies when the caller is allowed to write them. */
export async function loadCart(deps: CartDeps): Promise<CartView | null> {
  const pair = readCartCookies(deps.cookies);
  if (pair === null) return null;
  try {
    const result = await deps.client.getCart(withToken(pair));
    if (result.ok) return result.body;
    if (result.status === 404) {
      try {
        clearCartCookies(deps.cookies, deps.siteUrl);
      } catch {
        // Next may refuse cookie writes while a page renders; the next action clears them instead.
      }
    }
    return null;
  } catch {
    return null;
  }
}

const QUANTITY_CAP = 100000;

/** The cart route sets a quantity, so add reads the current quantity and sends current plus requested. */
export async function addLine(
  deps: CartDeps,
  country: string,
  variantId: string,
  quantity: number,
): Promise<Outcome<CartView>> {
  const ensured = await ensureCart(deps, country);
  if (!ensured.ok) return ensured;
  const current = (await loadCart(deps))?.lines.find((line) => line.variant_id === variantId)?.quantity ?? 0;
  if (current + quantity > QUANTITY_CAP) return fail({ key: 'bad_input', requestId: null });
  return putLine(deps, ensured.value, variantId, current + quantity);
}

export async function setLine(deps: CartDeps, variantId: string, quantity: number): Promise<Outcome<CartView>> {
  const pair = readCartCookies(deps.cookies);
  if (pair === null) return fail({ key: 'not_found', requestId: null });
  return quantity === 0 ? removeLine(deps, variantId) : putLine(deps, pair, variantId, quantity);
}

async function putLine(
  deps: CartDeps,
  pair: CartPair,
  variantId: string,
  quantity: number,
): Promise<Outcome<CartView>> {
  try {
    const result = await deps.client.setCartLine({
      ...withToken(pair),
      variant_id: variantId,
      body: { quantity },
    });
    return result.ok ? { ok: true, value: result.body } : fail(describeError(result));
  } catch {
    return fail(describeThrown());
  }
}

export async function removeLine(deps: CartDeps, variantId: string): Promise<Outcome<CartView>> {
  const pair = readCartCookies(deps.cookies);
  if (pair === null) return fail({ key: 'not_found', requestId: null });
  try {
    const result = await deps.client.removeCartLine({
      ...withToken(pair),
      variant_id: variantId,
    });
    return result.ok ? { ok: true, value: result.body } : fail(describeError(result));
  } catch {
    return fail(describeThrown());
  }
}

export type CodeOutcome = { ok: true; value: CartView } | { ok: false; reason: ReturnType<typeof describePromotion> };

export async function applyCode(deps: CartDeps, code: string): Promise<CodeOutcome> {
  const pair = readCartCookies(deps.cookies);
  if (pair === null) return { ok: false, reason: 'not_found' };
  try {
    const result = await deps.client.applyPromotion({
      ...withToken(pair),
      body: { code },
    });
    if (!result.ok) return { ok: false, reason: describePromotion(result) };
    const cart = await loadCart(deps);
    return cart === null ? { ok: false, reason: 'unknown' } : { ok: true, value: cart };
  } catch {
    return { ok: false, reason: 'network' };
  }
}

export async function removeCode(deps: CartDeps): Promise<Outcome<CartView>> {
  const pair = readCartCookies(deps.cookies);
  if (pair === null) return fail({ key: 'not_found', requestId: null });
  try {
    const result = await deps.client.removePromotion(withToken(pair));
    if (!result.ok) return fail(describeError(result));
    const cart = await loadCart(deps);
    return cart === null ? fail({ key: 'unknown', requestId: null }) : { ok: true, value: cart };
  } catch {
    return fail(describeThrown());
  }
}

/** The country cookie holds a country code the shipping zones serve. */
export async function readCountry(
  client: Client,
  store: { get(name: string): { value: string } | undefined },
): Promise<string> {
  const listed = await client.listRegions({}).catch(() => null);
  const codes = listed?.ok ? listed.body.items.map((item) => item.code) : [];
  const chosen = store.get('country')?.value ?? '';
  return codes.includes(chosen) ? chosen : (codes[0] ?? 'IN');
}
