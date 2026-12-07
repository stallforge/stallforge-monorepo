import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');
const ordersManifest = JSON.parse(fs.readFileSync(path.join(pluginsRoot, 'orders/plugin.json'), 'utf8')) as {
  services?: Array<{ name: string }>;
};

const hasDocumentView = (ordersManifest.services ?? []).some((service) => service.name === 'get_order_document_view');
if (!hasDocumentView) {
  throw new Error('orders plugin is missing get_order_document_view; the orders document-view work must land first');
}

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
  'orders',
] as const;

const numberSeries = [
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
  {
    name: 'invoice',
    prefix: 'INV-',
    include_year: false,
    pad_width: 6,
    start: 1,
    scope_level: 'store' as const,
  },
  {
    name: 'credit_note',
    prefix: 'CN-',
    include_year: false,
    pad_width: 6,
    start: 1,
    scope_level: 'store' as const,
  },
];

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create({ numberSeries });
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

async function placeDiscountedOrder(host: Host, sku: string, email: string, key: string, optionId: string) {
  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      title: `Invoice ${sku}`,
      handle: `invoice-${sku.toLowerCase()}`,
      price_min_minor: '10000',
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
    body: { variant_id: variantId, currency: 'USD', amount: '10000' },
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
  await host.callRoute('tax-manual', {
    method: 'PUT',
    path: '/rates',
    params: {},
    query: {},
    headers: {},
    body: {
      country: 'US',
      region: null,
      tax_class: 'standard',
      rate_bps: 1000,
      name: 'US Sales',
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
  const shipping = await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/shipping`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { option_id: optionId },
  });
  assert.equal(shipping.status, 200, JSON.stringify(shipping.body));

  await host.callHandler('cart', 'setAdjustments', {
    cart_id: cartId,
    source: 'promotion',
    adjustments: [
      {
        kind: 'discount',
        label: 'Ten off',
        code: 'SAVE10',
        rule: { type: 'percentage', bps: 1000 },
      },
    ],
  } as never);

  const placed = await host.callRoute('orders', {
    method: 'POST',
    path: '/checkout',
    params: {},
    query: {},
    headers: { 'idempotency-key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'tok_ok' } },
  });
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  return placed.body as {
    id: string;
    number: string;
    subtotal: string;
    shipping_total: string;
    tax_total: string;
    discount_total: string;
    discount_code: string | null;
    total: string;
    lines: Array<{ id: string; tax_lines?: unknown[] }>;
  };
}

test('real orders chain: invoice snapshot matches the order document view with a discount', async () => {
  await withHost(async (host) => {
    await host.setSetting('orders', 'mode', 'live');
    const optionId = await ensureShippingOption(host);
    const order = await placeDiscountedOrder(host, 'INVINT1', 'invoice-int@example.com', 'inv-int-place-1', optionId);
    assert.equal(order.discount_code, 'SAVE10');
    assert.ok(typeof order.discount_total === 'string');

    const view = (await host.callHandler('orders', 'getOrderDocumentViewService', {
      order_id: order.id,
    })) as { order: Record<string, unknown> };
    assert.equal(view.order.discount_code, 'SAVE10');
    assert.equal(view.order.discount_total, order.discount_total);

    const issued = await host.callRoute('invoicing', {
      method: 'POST',
      path: `/orders/${order.id}/invoice`,
      params: { order_id: order.id },
      query: {},
      headers: { 'idempotency-key': 'inv-int-1' },
      body: {},
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    const doc = (issued.body as { document: Record<string, unknown> }).document;
    assert.equal(doc.subtotal, view.order.subtotal);
    assert.equal(doc.shipping_total, view.order.shipping_total);
    assert.equal(doc.tax_total, view.order.tax_total);
    assert.equal(doc.discount_total, view.order.discount_total);
    assert.equal(doc.discount_code, view.order.discount_code);
    assert.equal(doc.total, view.order.total);
    assert.deepEqual(doc.lines, view.order.lines);

    const sub = BigInt(String(doc.subtotal));
    const ship = BigInt(String(doc.shipping_total));
    const tax = BigInt(String(doc.tax_total));
    const disc = BigInt(String(doc.discount_total));
    const tot = BigInt(String(doc.total));
    assert.equal(sub + ship + tax - disc, tot);

    const credit = await host.callRoute('invoicing', {
      method: 'POST',
      path: `/orders/${order.id}/credit-notes`,
      params: { order_id: order.id },
      query: {},
      headers: { 'idempotency-key': 'inv-int-cn' },
      body: { amount: '500', reason: 'partial credit', refund_ref: 'int-r1' },
    });
    assert.equal(credit.status, 201, JSON.stringify(credit.body));

    const listed = await host.callRoute('invoicing', {
      method: 'GET',
      path: '/documents',
      params: {},
      query: { order_id: order.id },
      headers: {},
      body: null,
    });
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<{ kind: string }> }).items;
    assert.equal(items.filter((item) => item.kind === 'invoice').length, 1);
    assert.equal(items.filter((item) => item.kind === 'credit_note').length, 1);
  });
});
