import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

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
  { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
  { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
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

async function seedGuestCart(
  host: Host,
  sku: string,
  email: string,
  stock = 5,
  quantity = 1,
): Promise<{ cartId: string; variantId: string }> {
  const zone = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/zones',
    params: {},
    query: {},
    headers: {},
    body: { name: `Zone-${sku}`, countries: ['US'] },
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
      label: 'Flat',
      amount: '500',
      currency: 'USD',
      estimated_days: 3,
    },
  });
  assert.equal(option.status, 201, JSON.stringify(option.body));
  const optionId = (option.body as { id: string }).id;

  const product = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      title: `Cross ${sku}`,
      handle: `cross-${sku.toLowerCase()}`,
      price_min_minor: '1200',
      available: true,
      status: 'published',
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(product.status, 201, JSON.stringify(product.body));
  const variantId = (product.body as { variants: Array<{ id: string }> }).variants[0].id;

  await host.callRoute('pricing', {
    method: 'PUT',
    path: '/prices',
    params: {},
    query: {},
    headers: {},
    body: { variant_id: variantId, currency: 'USD', amount: '1200' },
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
      available: stock,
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
    body: { variant_id: variantId, quantity },
  });
  const addr = {
    first_name: 'Ada',
    last_name: 'Lovelace',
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
    body: { email, shipping_address: addr, billing_address: addr },
  });
  await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/shipping`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { option_id: optionId },
  });
  return { cartId, variantId };
}

async function stockOf(host: Host, variantId: string): Promise<number> {
  const levels = await host.callRoute('inventory', {
    method: 'GET',
    path: '/levels',
    params: {},
    query: { variant_id: variantId },
    headers: {},
    body: null,
  });
  return (levels.body as { items: Array<{ available: number }> }).items.reduce((sum, row) => sum + row.available, 0);
}

test('claims guest order after customer email verification and restocks once when canceling a paid order', async () => {
  await withHost(async (host) => {
    const email = 'Ada.Lovelace@Example.test';
    const { cartId, variantId } = await seedGuestCart(host, 'CROSS-1', email, 5, 2);
    assert.equal(await stockOf(host, variantId), 5);

    const placed = await host.callRoute('orders', {
      method: 'POST',
      path: '/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'cross-chk-1' },
      body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'tok_ok' } },
    });
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    const order = placed.body as { id: string; customer_id: string | null; payment_state: string };
    assert.equal(order.customer_id, null);
    assert.equal(order.payment_state, 'captured');
    assert.equal(await stockOf(host, variantId), 3);

    const created = (await host.callHandler('customers', 'createCustomerService', {
      email: 'ada.lovelace@example.test',
      first_name: 'Ada',
      last_name: 'Lovelace',
    })) as { customer: { id: string } };
    const customerId = created.customer.id;

    await assert.rejects(
      host.callHandler('orders', 'claimGuestOrdersService', {
        customer_id: customerId,
        email: 'ada.lovelace@example.test',
      }),
      { code: 'forbidden' },
    );

    await host.callHandler('customers', 'updateCustomerService', {
      customer_id: customerId,
      patch: { email_verified_at: '2030-01-01T00:00:00.000Z' },
    });

    const claimed = (await host.callHandler('orders', 'claimGuestOrdersService', {
      customer_id: customerId,
      email: 'ada.lovelace@example.test',
    })) as { claimed_count: number; order_ids: string[] };
    assert.deepEqual(claimed, { claimed_count: 1, order_ids: [order.id] });

    const fetched = (await host.callHandler('orders', 'getOrderForCustomerService', {
      customer_id: customerId,
      order_id: order.id,
    })) as { order: { id: string } };
    assert.equal(fetched.order.id, order.id);

    const canceled = (await host.callHandler('orders', 'cancelOrderService', {
      order_id: order.id,
      customer_id: customerId,
      actor: `customer:${customerId}`,
      reason: 'changed mind',
    })) as { canceled: boolean; replayed: boolean; inventory: { released: boolean; restocked: unknown[] } };
    assert.equal(canceled.canceled, true);
    assert.equal(canceled.replayed, false);
    assert.equal(canceled.inventory.restocked.length, 1);
    assert.equal(await stockOf(host, variantId), 5);

    const canceledAgain = await host.callHandler('orders', 'cancelOrderService', {
      order_id: order.id,
      customer_id: customerId,
      actor: `customer:${customerId}`,
    });
    assert.deepEqual(canceledAgain, { canceled: true, replayed: true, inventory: null });
    assert.equal(await stockOf(host, variantId), 5);
  });
});

test('erasure event anonymizes customer orders and matching guest orders via host event bus', async () => {
  await withHost(async (host) => {
    const email = 'Grace.Hopper@Example.test';
    const hash = createHash('sha256').update('grace.hopper@example.test').digest('hex');
    const { cartId } = await seedGuestCart(host, 'CROSS-ERA', email, 5, 1);
    const placed = await host.callRoute('orders', {
      method: 'POST',
      path: '/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'cross-era-1' },
      body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'tok_ok' } },
    });
    assert.equal(placed.status, 201);
    const guestOrder = placed.body as { id: string };

    const created = (await host.callHandler('customers', 'createCustomerService', {
      email: 'grace.hopper@example.test',
      first_name: 'Grace',
      last_name: 'Hopper',
    })) as { customer: { id: string } };
    const customerId = created.customer.id;

    const emitExternal = Reflect.get(host, 'emitExternal') as (
      name: string,
      payload: unknown,
    ) => Promise<{ delivered: number }>;
    await emitExternal.call(host, 'privacy.erasure_requested', {
      request_id: 'req-era-1',
      customer_id: customerId,
      email_hash: hash,
    });

    const completions = host
      .emitted()
      .filter((event) => event.name === 'privacy.erasure_completed')
      .map((event) => event.payload);
    assert.ok(
      completions.some(
        (payload) =>
          (payload as { request_id?: string; plugin?: string }).request_id === 'req-era-1' &&
          (payload as { plugin?: string }).plugin === 'orders',
      ),
    );

    const view = (await host.callHandler('orders', 'getOrderDocumentViewService', {
      order_id: guestOrder.id,
    })) as { order: { email: string | null; billing_address: unknown; ship_to: Record<string, unknown> } };
    assert.equal(view.order.email, null);
    assert.equal(view.order.billing_address, null);
    assert.deepEqual(view.order.ship_to, { country: 'US' });
  });
});
