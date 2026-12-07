// Loads the cart with its dependencies on the testkit host and builds carts through the public routes.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const here = path.dirname(fileURLToPath(import.meta.url));
const cartDir = path.resolve(here, '../..');
const pluginsRoot = path.resolve(here, '../../..');

export type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const deps = ['catalog', 'pricing', 'customers', 'shipping-manual', 'tax-manual'] as const;

export async function withCommerce(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    for (const name of deps) {
      const loaded = await host.load(path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    const cart = await host.load(cartDir);
    assert.equal(cart.state, 'active', cart.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

export async function seedVariant(
  host: Host,
  sku: string,
  amount: string,
  options: { currency?: string; requires_shipping?: boolean } = {},
): Promise<{ variantId: string; productId: string }> {
  const currency = options.currency ?? 'USD';
  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      title: `Widget ${sku}`,
      handle: `widget-${sku.toLowerCase()}`,
      price_min_minor: amount,
      available: true,
      variants: [{ sku, weight_grams: 250, requires_shipping: options.requires_shipping ?? false }],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body as { id: string; variants: Array<{ id: string }> };
  const variantId = product.variants[0].id;
  for (const code of new Set([currency, 'USD'])) {
    const priced = await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: variantId, currency: code, amount, includes_tax: false },
    });
    assert.ok(priced.status === 200 || priced.status === 201, JSON.stringify(priced.body));
  }
  return { variantId, productId: product.id };
}

/** A storefront cart and the token the storefront would hold for it. */
export async function storeCart(host: Host, currency = 'USD'): Promise<{ cartId: string; token: string }> {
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

export async function putStoreLine(
  host: Host,
  cart: { cartId: string; token: string },
  variantId: string,
  quantity: number,
) {
  const answer = await host.callRoute('cart', {
    method: 'PUT',
    path: `/store/carts/${cart.cartId}/lines/${variantId}`,
    params: { id: cart.cartId, variant_id: variantId },
    query: {},
    headers: { 'x-cart-token': cart.token },
    body: { quantity },
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

export async function cartLines(host: Host, cartId: string): Promise<Array<{ variant_id: string; quantity: number }>> {
  const answer = await host.callRoute('cart', {
    method: 'GET',
    path: `/carts/${cartId}`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: null,
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const lines = (answer.body as { lines: Array<{ variant_id: string; quantity: number }> }).lines;
  return lines
    .map((line) => ({ variant_id: line.variant_id, quantity: Number(line.quantity) }))
    .sort((a, b) => a.variant_id.localeCompare(b.variant_id));
}

export const usAddress = {
  first_name: 'Ada',
  last_name: 'Example',
  line1: '1 Main St',
  city: 'Sacramento',
  region: 'US-CA',
  postal_code: '95814',
  country: 'US',
};

export async function seedShipping(host: Host): Promise<string> {
  const zone = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/zones',
    params: {},
    query: {},
    headers: {},
    body: { name: 'United States', countries: ['US'] },
  });
  assert.equal(zone.status, 201, JSON.stringify(zone.body));
  const option = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/options',
    params: {},
    query: {},
    headers: {},
    body: {
      zone_id: (zone.body as { id: string }).id,
      type: 'flat',
      label: 'US Flat',
      amount: '500',
      currency: 'USD',
      estimated_days: 3,
    },
  });
  assert.equal(option.status, 201, JSON.stringify(option.body));
  return (option.body as { id: string }).id;
}

export async function cartExists(host: Host, cartId: string): Promise<boolean> {
  const answer = await host.callRoute('cart', {
    method: 'GET',
    path: `/carts/${cartId}`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: null,
  });
  if (answer.status === 200) return true;
  assert.equal((answer.body as { error?: { code?: string } }).error?.code, 'not_found', JSON.stringify(answer.body));
  return false;
}

export async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: { code?: string }) => error.code === code);
}
