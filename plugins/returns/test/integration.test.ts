import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const here = path.dirname(fileURLToPath(import.meta.url));
const returnsDir = path.resolve(here, '..');
const pluginsDir = path.resolve(here, '../..');

function declaredServices(plugin: string): string[] {
  const manifest = JSON.parse(readFileSync(path.join(pluginsDir, plugin, 'plugin.json'), 'utf8')) as {
    services?: Array<{ name: string }>;
  };
  return (manifest.services ?? []).map((service) => service.name);
}

const REQUIRED: Array<[string, string]> = [
  ['orders', 'get_order_document_view'],
  ['orders', 'refund_order'],
  ['orders', 'set_return_state'],
  ['inventory', 'restock'],
];

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const deps = [
  'catalog',
  'pricing',
  'inventory',
  'customers',
  'shipping-manual',
  'tax-manual',
  'payment-manual',
  'cart',
  'orders',
  'invoicing',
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
      const loaded = await host.load(path.join(pluginsDir, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    const returns = await host.load(returnsDir);
    assert.equal(returns.state, 'active', returns.errors.join('; '));
    await host.setSetting('orders', 'mode', 'live');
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
      title: `Return ${sku}`,
      handle: `return-${sku.toLowerCase()}`,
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
  await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/shipping`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { option_id: optionId },
  });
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
  return {
    order: placed.body as {
      id: string;
      number: string;
      customer_id: string | null;
      lines: Array<{ id: string; variant_id: string; quantity: number; unit_price: string }>;
      payment_state: string;
      return_state: string;
    },
    variantId: variantId as string,
  };
}

describe('returns integration', () => {
  test('the real orders and inventory plugins declare the services this plugin calls', () => {
    for (const [plugin, service] of REQUIRED) {
      assert.ok(declaredServices(plugin).includes(service), `plugin ${plugin} does not declare the service ${service}`);
    }
  });

  test('real chain: ship, return, restock, refund, credit note, and ledger', async () => {
    await withHost(async (host) => {
      const optionId = await ensureShippingOption(host);
      const { order, variantId } = await placeDiscountedOrder(
        host,
        'RETINT1',
        'returns-int@example.com',
        'ret-int-place-1',
        optionId,
      );

      const shipped = await host.callHandler('orders', 'setFulfillmentStateService', {
        order_id: order.id,
        to: 'shipped',
        actor: 'staff:1',
      });
      assert.ok(shipped);

      const invoice = await host.callRoute('invoicing', {
        method: 'POST',
        path: `/orders/${order.id}/invoice`,
        params: { order_id: order.id },
        query: {},
        headers: { 'idempotency-key': 'ret-inv-1' },
        body: {},
      });
      assert.equal(invoice.status, 201, JSON.stringify(invoice.body));

      const levelsBefore = await host.callRoute('inventory', {
        method: 'GET',
        path: '/levels',
        params: {},
        query: { variant_id: variantId },
        headers: {},
        body: null,
      });
      assert.equal(levelsBefore.status, 200, JSON.stringify(levelsBefore.body));
      const beforeItems = (levelsBefore.body as { items: Array<{ variant_id: string; available: number }> }).items;
      const before = beforeItems.find((row) => row.variant_id === variantId)?.available ?? 0;

      const lineId = order.lines[0]?.id;
      assert.ok(lineId);
      const created = await host.callRoute('returns', {
        method: 'POST',
        path: `/orders/${order.id}/returns`,
        params: { order_id: order.id },
        query: {},
        headers: { 'idempotency-key': 'ret-int-1' },
        body: { items: [{ order_line_id: lineId, quantity: 1, reason_code: 'damaged' }] },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const returnId = (created.body as { id: string }).id;

      await host.callRoute('returns', {
        method: 'POST',
        path: `/returns/${returnId}/approve`,
        params: { id: returnId },
        query: {},
        headers: { 'idempotency-key': 'ret-int-apr' },
        body: {},
      });
      const received = await host.callRoute('returns', {
        method: 'POST',
        path: `/returns/${returnId}/receive`,
        params: { id: returnId },
        query: {},
        headers: { 'idempotency-key': 'ret-int-rcv' },
        body: {
          items: [{ order_line_id: lineId, quantity: 1, restock: true }],
          location_id: 'main',
        },
      });
      assert.equal(received.status, 200, JSON.stringify(received.body));

      const levelsAfter = await host.callRoute('inventory', {
        method: 'GET',
        path: '/levels',
        params: {},
        query: { variant_id: variantId },
        headers: {},
        body: null,
      });
      assert.equal(levelsAfter.status, 200, JSON.stringify(levelsAfter.body));
      const afterItems = (levelsAfter.body as { items: Array<{ variant_id: string; available: number }> }).items;
      const after = afterItems.find((row) => row.variant_id === variantId)?.available ?? 0;
      assert.equal(after, before + 1);

      const movements = await host.callRoute('inventory', {
        method: 'GET',
        path: '/movements',
        params: {},
        query: { variant_id: variantId },
        headers: {},
        body: null,
      });
      assert.equal(movements.status, 200, JSON.stringify(movements.body));
      const moves = (movements.body as { items: Array<{ reason: string; ref: string; delta: number }> }).items;
      assert.ok(moves.some((row) => row.reason === 'return' && row.ref === `return:${returnId}:${lineId}`));

      const refunded = await host.callRoute('returns', {
        method: 'POST',
        path: `/returns/${returnId}/refund`,
        params: { id: returnId },
        query: {},
        headers: { 'idempotency-key': 'ret-int-ref' },
        body: { amount: '1000' },
      });
      assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
      assert.equal((refunded.body as { credit_note_status: string }).credit_note_status, 'issued');
      assert.equal((refunded.body as { credit_note_number: string }).credit_note_number, 'CN-000001');

      // Document view omits return_state; assert payment via view and return via change log.
      const view = (await host.callHandler('orders', 'getOrderDocumentViewService', {
        order_id: order.id,
      })) as { order: { payment_state: string } };
      assert.ok(
        view.order.payment_state === 'partially_refunded' || view.order.payment_state === 'refunded',
        view.order.payment_state,
      );

      const changes = (await host.callHandler('orders', 'listOrderChangesService', {
        order_id: order.id,
      })) as { items: Array<{ summary?: { dimension?: string; to?: string } }> };
      const returnMoves = changes.items.filter((row) => row.summary?.dimension === 'return');
      assert.ok(
        returnMoves.some((row) => row.summary?.to === 'refunded'),
        JSON.stringify(returnMoves),
      );

      const replay = await host.callRoute('returns', {
        method: 'POST',
        path: `/returns/${returnId}/refund`,
        params: { id: returnId },
        query: {},
        headers: { 'idempotency-key': 'ret-int-ref-2' },
        body: { amount: '1000' },
      });
      assert.equal(replay.status, 200);
      assert.equal((replay.body as { replayed: boolean }).replayed, true);

      const payments = await host.callRoute('orders', {
        method: 'GET',
        path: `/orders/${order.id}/payments`,
        params: { id: order.id },
        query: {},
        headers: {},
        body: null,
      });
      assert.equal(payments.status, 200, JSON.stringify(payments.body));
      const items = (payments.body as { items: Array<{ kind: string }> }).items;
      assert.equal(items.filter((row) => row.kind === 'refund').length, 1);
    });
  });
});
