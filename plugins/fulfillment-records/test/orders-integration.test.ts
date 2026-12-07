import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => Array<{ action: string; details: unknown }>;
};

const deps = [
  'catalog',
  'pricing',
  'inventory',
  'shipping-manual',
  'tax-manual',
  'payment-manual',
  'customers',
  'cart',
  'orders',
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
  const host = (await createTestkitAdapter().create({ numberSeries: orderSeries })) as Host;
  try {
    for (const name of deps) {
      const loaded = await host.load(path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    const plugin = await host.load(pluginDir);
    assert.equal(plugin.state, 'active', plugin.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function ensureShippingOption(host: Host): Promise<string> {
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
  return (option.body as { id: string }).id;
}

async function placeOrder(host: Host, sku: string, email: string, key: string, optionId: string) {
  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      title: `Fulfill ${sku}`,
      handle: `fulfill-${sku.toLowerCase()}`,
      price_min_minor: '2500',
      available: true,
      status: 'published',
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const variantId = (created.body as { variants: Array<{ id: string }> }).variants[0]?.id;
  assert.ok(variantId);
  await host.callRoute('pricing', {
    method: 'PUT',
    path: '/prices',
    params: {},
    query: {},
    headers: {},
    body: { variant_id: variantId, currency: 'USD', amount: '2500' },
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
    body: { variant_id: variantId, quantity: 2 },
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
  const shipping = await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/shipping`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { option_id: optionId },
  });
  assert.equal(shipping.status, 200, JSON.stringify(shipping.body));

  const placed = await host.callRoute('orders', {
    method: 'POST',
    path: '/checkout',
    params: {},
    query: {},
    headers: { 'idempotency-key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'tok_ok' } },
  });
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  return placed.body as { id: string; number: string; lines: Array<{ id: string; quantity: number }> };
}

test('orders integration: partial fulfill, refund replay, cancel, timeline without contact_index', async () => {
  await withHost(async (host) => {
    const optionId = await ensureShippingOption(host);
    const order = await placeOrder(host, 'FULINT1', 'fulfill@example.com', 'ful-int-place-1', optionId);
    const lineId = order.lines[0]?.id;
    assert.ok(lineId);

    const partial = await host.callRoute('fulfillment-records', {
      method: 'POST',
      path: `/orders/${order.id}/fulfillments`,
      params: { order_id: order.id },
      query: {},
      headers: { 'idempotency-key': 'ful-int-part' },
      body: { items: [{ order_line_id: lineId, quantity: 1 }] },
    });
    assert.equal(partial.status, 201, JSON.stringify(partial.body));
    const fulfillmentId = (partial.body as { id: string }).id;

    const shipped = await host.callRoute('fulfillment-records', {
      method: 'POST',
      path: `/orders/${order.id}/fulfillments/${fulfillmentId}/ship`,
      params: { order_id: order.id, fulfillment_id: fulfillmentId },
      query: {},
      headers: {},
      body: { carrier: 'manual', tracking_number: 'TRACK1' },
    });
    assert.equal(shipped.status, 200, JSON.stringify(shipped.body));
    assert.equal(
      (shipped.body as { order_state?: { fulfillment_state?: string } }).order_state?.fulfillment_state,
      'partially_fulfilled',
    );

    const refund1 = await host.callRoute('fulfillment-records', {
      method: 'POST',
      path: `/orders/${order.id}/refunds`,
      params: { order_id: order.id },
      query: {},
      headers: { 'idempotency-key': 'ful-int-refund' },
      body: { amount: '500' },
    });
    assert.equal(refund1.status, 200, JSON.stringify(refund1.body));
    const refund2 = await host.callRoute('fulfillment-records', {
      method: 'POST',
      path: `/orders/${order.id}/refunds`,
      params: { order_id: order.id },
      query: {},
      headers: { 'idempotency-key': 'ful-int-refund' },
      body: { amount: '500' },
    });
    assert.equal(refund2.status, 200);
    assert.equal((refund2.body as { replayed?: boolean }).replayed, true);
    const refunds = await host.callRoute('fulfillment-records', {
      method: 'GET',
      path: `/orders/${order.id}/refunds`,
      params: { order_id: order.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((refunds.body as { items: unknown[] }).items.length, 1);

    const cancelOrder = await placeOrder(host, 'FULINT2', 'cancel@example.com', 'ful-int-place-2', optionId);
    const canceled = await host.callRoute('fulfillment-records', {
      method: 'POST',
      path: `/orders/${cancelOrder.id}/cancel`,
      params: { order_id: cancelOrder.id },
      query: {},
      headers: { 'idempotency-key': 'ful-int-cancel' },
      body: {},
    });
    assert.equal(canceled.status, 200, JSON.stringify(canceled.body));
    assert.equal((canceled.body as { canceled?: boolean }).canceled, true);

    const timeline = await host.callRoute('fulfillment-records', {
      method: 'GET',
      path: `/orders/${order.id}/timeline`,
      params: { order_id: order.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(timeline.status, 200, JSON.stringify(timeline.body));
    const kinds = (timeline.body as { items: Array<{ kind: string; source: string }> }).items.map((item) => item.kind);
    assert.equal(kinds.includes('contact_index'), false);
    assert.ok(kinds.includes('fulfillment_created') || kinds.includes('fulfillment_shipped'));
    assert.ok(kinds.includes('refund_created'));
    assert.ok(kinds.some((kind) => kind === 'transition' || kind === 'claimed' || kind === 'contact_updated'));
  });
});
