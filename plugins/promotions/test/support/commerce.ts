// Loads promotions with the cart and its dependencies on the testkit host, plus fixtures built through public routes.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const here = path.dirname(fileURLToPath(import.meta.url));
const promotionsDir = path.resolve(here, '../..');
const pluginsRoot = path.resolve(here, '../../..');

export type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;
export type StoreCart = { cartId: string; token: string };

const deps = ['catalog', 'pricing', 'customers', 'shipping-manual', 'tax-manual', 'cart'] as const;

export const usAddress = {
  first_name: 'Ada',
  last_name: 'Example',
  line1: '1 Main St',
  city: 'Sacramento',
  region: 'US-CA',
  postal_code: '95814',
  country: 'US',
};

export async function withPromotions(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    for (const name of deps) {
      const loaded = await host.load(path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    const loaded = await host.load(promotionsDir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

let skuCounter = 0;

export async function seedProduct(
  host: Host,
  amount: string,
  options: { requires_shipping?: boolean; currency?: string } = {},
): Promise<{ variantId: string; productId: string }> {
  skuCounter += 1;
  const sku = `PR-${skuCounter}`;
  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      title: `Fake product ${sku}`,
      handle: `fake-product-${skuCounter}`,
      variants: [{ sku, weight_grams: 250, requires_shipping: options.requires_shipping ?? false }],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body as { id: string; variants: Array<{ id: string }> };
  const variantId = product.variants[0].id;
  const priced = await host.callRoute('pricing', {
    method: 'PUT',
    path: '/prices',
    params: {},
    query: {},
    headers: {},
    body: { variant_id: variantId, currency: options.currency ?? 'USD', amount, includes_tax: false },
  });
  assert.ok(priced.status === 200 || priced.status === 201, JSON.stringify(priced.body));
  return { variantId, productId: product.id };
}

export async function storeCart(host: Host, currency = 'USD'): Promise<StoreCart> {
  const created = await host.callRoute('cart', {
    method: 'POST',
    path: '/store/carts',
    params: {},
    query: {},
    headers: {},
    body: { currency, country: 'US' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const token = created.headers?.['x-cart-token'];
  assert.equal(typeof token, 'string');
  return { cartId: String((created.body as { id: string }).id), token: String(token) };
}

export async function storeCall(
  host: Host,
  plugin: string,
  cart: StoreCart,
  method: string,
  routePath: string,
  body: unknown,
  params: Record<string, string> = {},
) {
  return host.callRoute(plugin, {
    method,
    path: routePath,
    params: { id: cart.cartId, ...params },
    query: {},
    headers: { 'x-cart-token': cart.token },
    body,
  });
}

/** A storefront cart holding the given variants, with addresses so it can be snapshotted. */
export async function cartWith(host: Host, lines: Array<[string, number]>, currency = 'USD'): Promise<StoreCart> {
  const cart = await storeCart(host, currency);
  for (const [variantId, quantity] of lines) {
    const answer = await storeCall(
      host,
      'cart',
      cart,
      'PUT',
      `/store/carts/${cart.cartId}/lines/${variantId}`,
      { quantity },
      { variant_id: variantId },
    );
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }
  const addressed = await storeCall(host, 'cart', cart, 'PUT', `/store/carts/${cart.cartId}/addresses`, {
    email: 'buyer@example.com',
    shipping_address: usAddress,
    billing_address: usAddress,
  });
  assert.equal(addressed.status, 200, JSON.stringify(addressed.body));
  return cart;
}

/** Gives a cart a customer the way sign-in does; returns the customer's cart id. */
export async function customerCart(host: Host, cart: StoreCart, customerId: string): Promise<string> {
  const merged = (await host.callHandler('cart', 'mergeCart', {
    guest_cart_id: cart.cartId,
    customer_id: customerId,
    guest_cart_token: cart.token,
  })) as { cart_id: string };
  return merged.cart_id;
}

let keyCounter = 0;

export async function adminCall(
  host: Host,
  method: string,
  routePath: string,
  body: unknown,
  params: Record<string, string> = {},
  query: Record<string, string> = {},
) {
  keyCounter += 1;
  return host.callRoute('promotions', {
    method,
    path: routePath,
    params,
    query,
    headers: { 'idempotency-key': `promo-test-${keyCounter}` },
    body,
  });
}

export async function createCode(host: Host, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const answer = await adminCall(host, 'POST', '/codes', body);
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  return answer.body as Record<string, unknown>;
}

export async function getCode(host: Host, id: string): Promise<Record<string, unknown>> {
  const answer = await adminCall(host, 'GET', `/codes/${id}`, null, { id });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body as Record<string, unknown>;
}

export type Snapshot = {
  subtotal: string;
  shipping: string;
  tax: string;
  discount_total: string;
  discount_code: string | null;
  total: string;
  adjustments: Array<{ kind: string; label: string; amount: string; source: string }>;
};

export async function snapshot(host: Host, cartId: string): Promise<Snapshot> {
  return (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as Snapshot;
}

export async function rejectsWith(promise: Promise<unknown>, code: string, reason?: string) {
  await assert.rejects(promise, (error: { code?: string; details?: { reason?: string } }) => {
    assert.equal(error.code, code, JSON.stringify(error));
    if (reason !== undefined) assert.equal(error.details?.reason, reason, JSON.stringify(error));
    return true;
  });
}

export function errorOf(answer: { body: unknown }): { code?: string; details?: { reason?: string } } {
  return (answer.body as { error?: { code?: string; details?: { reason?: string } } }).error ?? {};
}
