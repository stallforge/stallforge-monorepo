import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { setKillAfter } from '../src/checkout.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ordersDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');
const fakePayment = path.resolve(pluginsRoot, '../packages/plugin-sdk/fixtures/fake-payment');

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

async function withHost(run: (host: Host) => Promise<void>, options: { secondProvider?: boolean } = {}) {
  const host = await createTestkitAdapter().create({ numberSeries: orderSeries });
  try {
    for (const name of deps) {
      const loaded = await host.load(path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    if (options.secondProvider) {
      const loaded = await host.load(fakePayment);
      assert.equal(loaded.state, 'active', `fake-payment: ${loaded.errors.join('; ')}`);
    }
    const orders = await host.load(ordersDir);
    assert.equal(orders.state, 'active', orders.errors.join('; '));
    await run(host);
  } finally {
    setKillAfter(null);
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

async function seedCart(host: Host, sku: string, amount: string, quantity = 1, optionId?: string) {
  const shippingOptionId = optionId ?? (await ensureShippingOption(host));
  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      title: `Order ${sku}`,
      handle: `order-${sku.toLowerCase().replaceAll('_', '-')}`,
      price_min_minor: amount,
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
    body: { variant_id: variantId, currency: 'USD', amount },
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
    body: { variant_id: variantId, quantity },
  });
  const addressed = await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/addresses`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: {
      shipping_address: {
        first_name: 'Test',
        last_name: 'Buyer',
        line1: '1 Market St',
        city: 'Austin',
        region: 'US-TX',
        postal_code: '78701',
        country: 'US',
      },
    },
  });
  assert.equal(addressed.status, 200, JSON.stringify(addressed.body));
  const shipped = await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/shipping`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { option_id: shippingOptionId },
  });
  assert.equal(shipped.status, 200, JSON.stringify(shipped.body));
  assert.equal((shipped.body as { shipping_option_id?: string }).shipping_option_id, shippingOptionId);

  return { cartId, variantId, amount, optionId: shippingOptionId };
}

function checkout(host: Host, cartId: string, key: string, token = 'tok_ok') {
  return host.callRoute('orders', {
    method: 'POST',
    path: '/checkout',
    params: {},
    query: {},
    headers: { 'idempotency-key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token } },
  });
}

test('checkout places one order; replay with the same key returns it', async () => {
  await withHost(async (host) => {
    const { cartId, amount } = await seedCart(host, 'ORD-1', '1299', 2);
    const key = 'attempt-happy-1';

    const first = await checkout(host, cartId, key);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const order = first.body as {
      id: string;
      number: string;
      state: string;
      payment_state: string;
      total: string;
      lines: Array<{ unit_price: string; quantity: number; sku: string }>;
    };
    assert.equal(typeof order.number, 'string');
    assert.ok(order.number.length > 0);
    assert.equal(order.state, 'open');
    // Default capture_mode is automatic, so payment moves to captured after placement.
    assert.equal(order.payment_state, 'captured');
    assert.equal(order.lines.length, 1);
    assert.equal(order.lines[0].unit_price, amount);
    assert.equal(order.lines[0].quantity, 2);
    assert.equal(order.total, String(BigInt(amount) * 2n + 500n));

    const replay = await checkout(host, cartId, key);
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal((replay.body as { id: string }).id, order.id);

    const got = await host.callRoute('orders', {
      method: 'GET',
      path: `/orders/${order.id}`,
      params: { id: order.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(got.status, 200);

    const emitted = host.emitted().filter((e) => e.name === 'order.placed' && e.source === 'orders');
    assert.equal(emitted.length, 1);
  });
});

test('stopping after each saga step and retrying yields one order', async () => {
  await withHost(async (host) => {
    const optionId = await ensureShippingOption(host);
    for (const step of [
      'snapshot',
      'reserve',
      'authorize',
      'allocate',
      'insert_order',
      'initial_change',
      'placed',
      'commit',
      'emit',
    ]) {
      const { cartId } = await seedCart(host, `KILL-${step}`, '1000', 1, optionId);
      const killKey = `kill-${step}`;
      setKillAfter(step);
      const killed = await checkout(host, cartId, killKey);
      assert.notEqual(
        killed.status,
        201,
        `expected kill at ${step}, got ${killed.status} ${JSON.stringify(killed.body)}`,
      );
      setKillAfter(null);
      const recovered = await checkout(host, cartId, killKey);
      assert.equal(recovered.status, 201, `recover after ${step}: ${JSON.stringify(recovered.body)}`);
    }

    const placed = host.emitted().filter((e) => e.name === 'order.placed' && e.source === 'orders');
    assert.equal(placed.length, 9);
  });
});

test('a guest order stores null customer_id with email and billing address', async () => {
  await withHost(async (host) => {
    const { cartId } = await seedCart(host, 'GUEST-1', '1100', 1);
    const email = 'guest@example.test';
    const billing = {
      line1: '1 Guest St',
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
      body: {
        email,
        billing_address: {
          first_name: 'Guest',
          last_name: 'Buyer',
          ...billing,
        },
      },
    });
    const placed = await checkout(host, cartId, 'guest-attempt-1');
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    const order = placed.body as {
      customer_id: string | null;
      email: string | null;
      billing_address: { line1?: string; country?: string } | null;
    };
    assert.equal(order.customer_id, null);
    assert.equal(order.email, email);
    assert.equal(order.billing_address?.country, 'US');
    assert.equal(order.billing_address?.line1, '1 Guest St');
  });
});

test('a crash between order insert and initial change is repaired on retry', async () => {
  await withHost(async (host) => {
    const { cartId } = await seedCart(host, 'REPAIR-1', '900', 1);
    const key = 'repair-initial-change';
    setKillAfter('initial_change');
    const killed = await checkout(host, cartId, key);
    assert.notEqual(killed.status, 201, JSON.stringify(killed.body));
    setKillAfter(null);
    const recovered = await checkout(host, cartId, key);
    assert.equal(recovered.status, 201, JSON.stringify(recovered.body));
    const orderId = (recovered.body as { id: string }).id;
    const moved = await host.callRoute('orders', {
      method: 'POST',
      path: `/orders/${orderId}/transition`,
      params: { id: orderId },
      query: {},
      headers: { 'idempotency-key': 'repair-transition' },
      body: { dimension: 'fulfillment', to: 'fulfilled' },
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    // Placement writes seq 1; automatic capture bumps the version; the transition is the next change.
    assert.ok((moved.body as { order: { version: number } }).order.version >= 2);
  });
});

test('a pending authorization creates a pending unpaid order with an extended hold', async () => {
  await withHost(async (host) => {
    const { cartId, variantId } = await seedCart(host, 'PEND-1', '1200', 1);
    const beforeAvailable = await host.callRoute('inventory', {
      method: 'GET',
      path: '/levels',
      params: {},
      query: { variant_id: variantId },
      headers: {},
      body: null,
    });
    const stockBefore = (beforeAvailable.body as { items: Array<{ available: number }> }).items.reduce(
      (sum, row) => sum + row.available,
      0,
    );

    const placed = await checkout(host, cartId, 'pending-attempt-1', 'tok_pending');
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    const order = placed.body as { id: string; state: string; payment_state: string };
    assert.equal(order.state, 'pending');
    assert.equal(order.payment_state, 'not_paid');

    const afterAvailable = await host.callRoute('inventory', {
      method: 'GET',
      path: '/levels',
      params: {},
      query: { variant_id: variantId },
      headers: {},
      body: null,
    });
    const stockAfter = (afterAvailable.body as { items: Array<{ available: number }> }).items.reduce(
      (sum, row) => sum + row.available,
      0,
    );
    assert.equal(stockAfter, stockBefore - 1);

    assert.equal(host.emitted().filter((e) => e.name === 'order.placed' && e.source === 'orders').length, 0);

    const pendingSession = host
      .emitted()
      .filter((e) => e.name === 'payment.status_changed' && e.source === 'payment-manual')
      .map((e) => e.payload as { session_id?: string; status?: string })
      .find((payload) => payload.status === 'pending');
    assert.ok(pendingSession?.session_id);

    const opened = (await host.callHandler('orders', 'paymentEvent', {
      provider: 'payment-manual',
      provider_ref: pendingSession.session_id,
      status: 'authorized',
    })) as { applied: boolean };
    assert.equal(opened.applied, true);

    const got = await host.callRoute('orders', {
      method: 'GET',
      path: `/orders/${order.id}`,
      params: { id: order.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(got.status, 200);
    const body = got.body as { state: string; payment_state: string };
    assert.equal(body.state, 'open');
    assert.equal(body.payment_state, 'authorized');
    assert.equal(host.emitted().filter((e) => e.name === 'order.placed' && e.source === 'orders').length, 0);
  });
});

test('a crash after the provider authorize and before finalize retries without a second charge', async () => {
  await withHost(async (host) => {
    const { cartId } = await seedCart(host, 'CRASH-AUTH', '1000', 1);
    const key = 'crash-after-provider';
    setKillAfter('provider');
    const killed = await checkout(host, cartId, key);
    assert.notEqual(killed.status, 201, JSON.stringify(killed.body));
    const statusChanges = host
      .emitted()
      .filter((e) => e.name === 'payment.status_changed' && e.source === 'payment-manual');
    const authorizedOnce = statusChanges.filter((e) => (e.payload as { status?: string }).status === 'authorized');
    assert.equal(authorizedOnce.length, 1);

    setKillAfter(null);
    const recovered = await checkout(host, cartId, key);
    assert.equal(recovered.status, 201, JSON.stringify(recovered.body));
    const after = host.emitted().filter((e) => e.name === 'payment.status_changed' && e.source === 'payment-manual');
    const authorizedAfter = after.filter((e) => (e.payload as { status?: string }).status === 'authorized');
    assert.equal(authorizedAfter.length, 1);
    assert.equal((recovered.body as { state: string }).state, 'open');
  });
});

test('checkout refuses client totals and failed authorization leaves no order', async () => {
  await withHost(async (host) => {
    const { cartId } = await seedCart(host, 'ORD-FAIL', '800', 1);

    const withTotal = await host.callRoute('orders', {
      method: 'POST',
      path: '/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'bad-total' },
      body: {
        cart_id: cartId,
        total: '1',
        payment: { provider: 'payment-manual', token: 'tok_ok' },
      },
    });
    assert.equal((withTotal.body as { error?: { code?: string } }).error?.code, 'bad_input');

    const withPrice = await host.callRoute('orders', {
      method: 'POST',
      path: '/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'bad-price' },
      body: {
        cart_id: cartId,
        unit_price: '1',
        payment: { provider: 'payment-manual', token: 'tok_ok' },
      },
    });
    assert.equal((withPrice.body as { error?: { code?: string } }).error?.code, 'bad_input');

    const declined = await checkout(host, cartId, 'attempt-fail', 'tok_fail');
    assert.equal((declined.body as { error?: { code?: string } }).error?.code, 'card_declined');

    const emitted = host.emitted().filter((e) => e.name === 'order.placed' && e.source === 'orders');
    assert.equal(emitted.length, 0);
  });
});

test('store checkout returns only the public order fields', async () => {
  await withHost(async (host) => {
    const { cartId } = await seedCart(host, 'STORE-CHK', '1299', 1);
    const answer = await host.callRoute('orders', {
      method: 'POST',
      path: '/store/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'store-checkout-1' },
      body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'tok_ok' } },
    });
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    const order = answer.body as Record<string, unknown>;
    assert.deepEqual(Object.keys(order).sort(), [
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
    assert.equal(order.lines, undefined);
    assert.equal(order.email, undefined);
    assert.equal(order.ship_to, undefined);
    assert.equal(order.attempt_id, undefined);
    assert.equal(typeof order.id, 'string');
    assert.equal(typeof order.number, 'string');
    assert.equal(order.state, 'open');
  });
});

type Tender = { provider: string; token: string; amount?: string };

function checkoutTenders(host: Host, cartId: string, key: string, payments: Tender[]) {
  return host.callRoute('orders', {
    method: 'POST',
    path: '/checkout',
    params: {},
    query: {},
    headers: { 'idempotency-key': key },
    body: { cart_id: cartId, payments },
  });
}

const statusEvents = (host: Host, source: string, status: string) =>
  host
    .emitted()
    .filter((e) => e.name === 'payment.status_changed' && e.source === source)
    .filter((e) => (e.payload as { status?: string }).status === status);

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

test('two tenders from different providers place one order, capture each, and replay authorizes nothing', async () => {
  await withHost(
    async (host) => {
      const { cartId } = await seedCart(host, 'TENDER-2', '1500', 1);
      const payments = [
        { provider: 'fake-payment', token: 'tok_ok', amount: '600' },
        { provider: 'payment-manual', token: 'tok_ok' },
      ];
      const placed = await checkoutTenders(host, cartId, 'tenders-happy', payments);
      assert.equal(placed.status, 201, JSON.stringify(placed.body));
      const order = placed.body as { id: string; state: string; payment_state: string };
      assert.equal(order.state, 'open');
      assert.equal(order.payment_state, 'captured');
      assert.equal(statusEvents(host, 'fake-payment', 'authorized').length, 1);
      assert.equal(statusEvents(host, 'payment-manual', 'authorized').length, 1);
      assert.equal(statusEvents(host, 'fake-payment', 'captured').length, 1);
      assert.equal(statusEvents(host, 'payment-manual', 'captured').length, 1);

      const replay = await checkoutTenders(host, cartId, 'tenders-happy', payments);
      assert.equal(replay.status, 201, JSON.stringify(replay.body));
      assert.equal((replay.body as { id: string }).id, order.id);
      assert.equal(statusEvents(host, 'fake-payment', 'authorized').length, 1);
      assert.equal(statusEvents(host, 'payment-manual', 'authorized').length, 1);
      assert.equal(host.emitted().filter((e) => e.name === 'order.placed').length, 1);
    },
    { secondProvider: true },
  );
});

test('a failing second tender voids the first, releases the hold and leaves no order', async () => {
  await withHost(
    async (host) => {
      const { cartId, variantId } = await seedCart(host, 'TENDER-FAIL', '1500', 1);
      const before = await stockOf(host, variantId);
      const payments = [
        { provider: 'payment-manual', token: 'tok_ok', amount: '1000' },
        { provider: 'fake-payment', token: 'tok_decline' },
      ];
      const failed = await checkoutTenders(host, cartId, 'tenders-fail', payments);
      const error = (failed.body as { error?: { code?: string; details?: { tender?: number } } }).error;
      assert.equal(error?.code, 'card_declined', JSON.stringify(failed.body));
      assert.equal(error?.details?.tender, 1);
      assert.equal(statusEvents(host, 'payment-manual', 'authorized').length, 1);
      assert.equal(statusEvents(host, 'payment-manual', 'canceled').length, 1);
      assert.equal(await stockOf(host, variantId), before);
      assert.equal(host.emitted().filter((e) => e.name === 'order.placed').length, 0);

      const again = await checkoutTenders(host, cartId, 'tenders-fail', payments);
      assert.equal((again.body as { error?: { code?: string } }).error?.code, 'card_declined');
      assert.equal(statusEvents(host, 'payment-manual', 'authorized').length, 1);
    },
    { secondProvider: true },
  );
});

test('a split that does not add up, or both payment forms, is bad_input before any provider call', async () => {
  await withHost(async (host) => {
    const { cartId } = await seedCart(host, 'TENDER-BAD', '1500', 1);
    const mismatch = await checkoutTenders(host, cartId, 'tenders-mismatch', [
      { provider: 'payment-manual', token: 'a', amount: '1' },
      { provider: 'payment-manual', token: 'b', amount: '1' },
    ]);
    assert.equal((mismatch.body as { error?: { code?: string } }).error?.code, 'bad_input');
    const over = await checkoutTenders(host, cartId, 'tenders-over', [
      { provider: 'payment-manual', token: 'a', amount: '99999999' },
      { provider: 'payment-manual', token: 'b' },
    ]);
    assert.equal((over.body as { error?: { code?: string } }).error?.code, 'bad_input');
    const both = await host.callRoute('orders', {
      method: 'POST',
      path: '/checkout',
      params: {},
      query: {},
      headers: { 'idempotency-key': 'tenders-both' },
      body: {
        cart_id: cartId,
        payment: { provider: 'payment-manual', token: 'a' },
        payments: [{ provider: 'payment-manual', token: 'a' }],
      },
    });
    assert.equal((both.body as { error?: { code?: string } }).error?.code, 'bad_input');
    assert.equal(host.emitted().filter((e) => e.name === 'payment.status_changed').length, 0);
  });
});

type LedgerAnswer = {
  items: Array<{ id: string; kind: string; tender: number; provider: string; amount: string; status: string }>;
  summary: {
    total: { authorized: string; captured: string; refunded: string };
    tenders: Array<{ tender: number; provider: string; captured: string; refunded: string }>;
  };
};

const listPayments = async (host: Host, orderId: string) => {
  const answer = await host.callRoute('orders', {
    method: 'GET',
    path: `/orders/${orderId}/payments`,
    params: { id: orderId },
    query: {},
    headers: {},
    body: null,
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body as LedgerAnswer;
};

const refund = (host: Host, orderId: string, key: string, body: Record<string, unknown>) =>
  host.callRoute('orders', {
    method: 'POST',
    path: `/orders/${orderId}/refund`,
    params: { id: orderId },
    query: {},
    headers: { 'idempotency-key': key },
    body,
  });

test('the payments route shows each tender; refunds follow payment_id or run from the last tender', async () => {
  await withHost(
    async (host) => {
      const { cartId } = await seedCart(host, 'TENDER-REFUND', '1500', 1);
      const placed = await checkoutTenders(host, cartId, 'tenders-refund', [
        { provider: 'fake-payment', token: 'tok_ok', amount: '600' },
        { provider: 'payment-manual', token: 'tok_ok' },
      ]);
      assert.equal(placed.status, 201, JSON.stringify(placed.body));
      const order = placed.body as { id: string; total: string };

      const ledger = await listPayments(host, order.id);
      const auths = ledger.items.filter((row) => row.kind === 'authorization');
      assert.deepEqual(auths.map((row) => [row.tender, row.provider, row.status]).sort(), [
        [0, 'fake-payment', 'succeeded'],
        [1, 'payment-manual', 'succeeded'],
      ]);
      assert.equal(ledger.summary.total.captured, order.total);
      const manualShare = String(BigInt(order.total) - 600n);

      const fakeAuth = auths.find((row) => row.provider === 'fake-payment');
      const one = await refund(host, order.id, 'refund-one', { amount: '100', payment_id: fakeAuth?.id });
      assert.equal(one.status, 200, JSON.stringify(one.body));

      const over = await refund(host, order.id, 'refund-over', { amount: String(BigInt(order.total)) });
      assert.equal((over.body as { error?: { code?: string } }).error?.code, 'bad_input');

      const rest = await refund(host, order.id, 'refund-rest', { amount: manualShare });
      assert.equal(rest.status, 200, JSON.stringify(rest.body));
      const after = await listPayments(host, order.id);
      assert.equal(after.summary.total.refunded, String(100n + BigInt(manualShare)));
      assert.deepEqual(
        after.summary.tenders.map((item) => [item.provider, item.refunded]),
        [
          ['fake-payment', '100'],
          ['payment-manual', manualShare],
        ],
      );
      const got = await host.callRoute('orders', {
        method: 'GET',
        path: `/orders/${order.id}`,
        params: { id: order.id },
        query: {},
        headers: {},
        body: null,
      });
      assert.equal((got.body as { payment_state: string }).payment_state, 'partially_refunded');
    },
    { secondProvider: true },
  );
});
