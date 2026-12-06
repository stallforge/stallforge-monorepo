import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { DUMMY_LOOKUP_EMAIL, LOOKUP_LATENCY_MS, LOOKUP_NOT_FOUND_MESSAGE, padLookupLatency } from '../src/lookup.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ordersDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const deps = [
  'catalog',
  'pricing',
  'inventory',
  'shipping-manual',
  'tax-manual',
  'payment-manual',
  'customers',
  'cart',
] as const;

const orderSeries = [
  {
    name: 'order',
    prefix: 'ORD-',
    include_year: false,
    pad_width: 6,
    start: 1,
    scope_level: 'store' as const,
  },
  {
    name: 'order_test',
    prefix: 'TEST-',
    include_year: false,
    pad_width: 6,
    start: 1,
    scope_level: 'store' as const,
  },
];

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create({ numberSeries: orderSeries });
  try {
    for (const name of deps) {
      const loaded = await host.load(path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    const orders = await host.load(ordersDir);
    assert.equal(orders.state, 'active', orders.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function seedGuestCart(host: Host, sku: string, email: string) {
  const zone = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/zones',
    params: {},
    query: {},
    headers: {},
    body: { name: 'US', countries: ['US'] },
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
  const optionId = (option.body as { id: string }).id;

  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      title: `Lookup ${sku}`,
      handle: `lookup-${sku.toLowerCase()}`,
      price_min_minor: '1299',
      available: true,
      status: 'published',
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const variantId = (created.body as { variants: Array<{ id: string }> }).variants[0].id;
  await host.callRoute('pricing', {
    method: 'PUT',
    path: '/prices',
    params: {},
    query: {},
    headers: {},
    body: { variant_id: variantId, currency: 'USD', amount: '1299' },
  });
  await host.callRoute('inventory', {
    method: 'PUT',
    path: '/levels',
    params: {},
    query: {},
    headers: {},
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 10,
      manage_inventory: true,
      allow_backorder: false,
    },
  });

  const cart = await host.callRoute('cart', {
    method: 'POST',
    path: '/carts',
    params: {},
    query: {},
    headers: {},
    body: { currency: 'USD', country: 'US' },
  });
  const cartId = (cart.body as { id: string }).id;
  await host.callRoute('cart', {
    method: 'POST',
    path: `/carts/${cartId}/lines`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { variant_id: variantId, quantity: 1 },
  });
  const address = {
    first_name: 'Test',
    last_name: 'Buyer',
    line1: '1 Market St',
    city: 'Austin',
    region: 'US-TX',
    postal_code: '78701',
    country: 'US',
  };
  await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/addresses`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { email, shipping_address: address, billing_address: address },
  });
  await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/shipping`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { option_id: optionId },
  });
  return cartId;
}

test('padLookupLatency waits until the floor from the start mark', async () => {
  const started = Date.now() - 10;
  const before = Date.now();
  await padLookupLatency(started, 80);
  const elapsed = Date.now() - before;
  assert.ok(elapsed >= 60, `expected at least ~70ms remaining, got ${elapsed}`);
  assert.equal(LOOKUP_LATENCY_MS, 250);
  assert.ok(DUMMY_LOOKUP_EMAIL.includes('@'));
  assert.equal(LOOKUP_NOT_FOUND_MESSAGE, 'order was not found');
});

test('unknown number and wrong email return the same body', async () => {
  await withHost(async (host) => {
    const email = 'buyer@example.com';
    const cartId = await seedGuestCart(host, 'LOOKUP1', email);
    const placed = await host.callRoute('orders', {
      method: 'POST',
      path: '/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'lookup-place-1' },
      body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'tok_ok' } },
    });
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    const order = placed.body as { number: string };

    const unknown = await host.callRoute('orders', {
      method: 'POST',
      path: '/store/lookup',
      params: {},
      query: {},
      headers: {},
      body: { number: 'NO-SUCH-ORDER', email },
    });
    const wrong = await host.callRoute('orders', {
      method: 'POST',
      path: '/store/lookup',
      params: {},
      query: {},
      headers: {},
      body: { number: order.number, email: 'other@example.com' },
    });
    assert.equal(unknown.status, 404);
    assert.equal(wrong.status, 404);
    assert.deepEqual(unknown.body, wrong.body);
    assert.equal((unknown.body as { error: { code: string; message: string } }).error.code, 'not_found');
    assert.equal((unknown.body as { error: { message: string } }).error.message, LOOKUP_NOT_FOUND_MESSAGE);

    const ok = await host.callRoute('orders', {
      method: 'POST',
      path: '/store/lookup',
      params: {},
      query: {},
      headers: {},
      body: { number: order.number, email },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const view = ok.body as Record<string, unknown>;
    assert.deepEqual(Object.keys(view).sort(), [
      'currency',
      'id',
      'number',
      'payment_state',
      'shipping_total',
      'state',
      'subtotal',
      'tax_total',
      'total',
    ]);
    assert.equal(view.email, undefined);
    assert.equal(view.ship_to, undefined);
    assert.equal(view.billing_address, undefined);
    assert.equal(view.lines, undefined);
    assert.equal(view.number, order.number);
  });
});

test('unknown-number and wrong-email timing spreads overlap', async () => {
  await withHost(async (host) => {
    const email = 'buyer@example.com';
    const cartId = await seedGuestCart(host, 'LOOKUPTIME', email);
    const placed = await host.callRoute('orders', {
      method: 'POST',
      path: '/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'lookup-time-1' },
      body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'tok_ok' } },
    });
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    const number = (placed.body as { number: string }).number;

    const samples = 6;
    const unknownTimes: number[] = [];
    const wrongTimes: number[] = [];
    for (let i = 0; i < samples; i += 1) {
      const u0 = Date.now();
      const unknown = await host.callRoute('orders', {
        method: 'POST',
        path: '/store/lookup',
        params: {},
        query: {},
        headers: {},
        body: { number: `MISSING-${i}`, email },
      });
      unknownTimes.push(Date.now() - u0);
      assert.equal(unknown.status, 404);

      const w0 = Date.now();
      const wrong = await host.callRoute('orders', {
        method: 'POST',
        path: '/store/lookup',
        params: {},
        query: {},
        headers: {},
        body: { number, email: 'wrong@example.com' },
      });
      wrongTimes.push(Date.now() - w0);
      assert.equal(wrong.status, 404);
    }

    const range = (values: number[]) => ({
      min: Math.min(...values),
      max: Math.max(...values),
    });
    const unknown = range(unknownTimes);
    const wrong = range(wrongTimes);
    const overlap = Math.min(unknown.max, wrong.max) >= Math.max(unknown.min, wrong.min);
    assert.ok(
      overlap,
      `expected overlapping spreads, unknown=${JSON.stringify(unknown)} wrong=${JSON.stringify(wrong)} samples unknown=${unknownTimes} wrong=${wrongTimes}`,
    );
  });
});
