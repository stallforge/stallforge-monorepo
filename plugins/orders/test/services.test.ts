import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  cancelOrder,
  claimGuestOrders,
  getOrderDocumentView,
  getOrderForCustomer,
  getOrderForStaff,
  getOrderNotificationView,
  listByCustomer,
  listByEmailHash,
  listOrderChanges,
  refundOrderService,
  setFulfillmentState,
  setReturnState,
  updateOrderContact,
} from '../src/services.ts';
import { memorySdk } from './support/memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));

function harness(options: Omit<Parameters<typeof memorySdk>[0], 'plugin' | 'manifests'> = {}) {
  return memorySdk({ plugin: 'orders', manifests: [manifest], ...options });
}

async function seedOrder(
  h: ReturnType<typeof memorySdk>,
  overrides: Record<string, unknown> = {},
  lines: Array<Record<string, unknown>> = [],
) {
  const order = await h.seed('orders', {
    series: 'order_test',
    number: `TEST-${String(Math.floor(Math.random() * 900000) + 100000)}`,
    currency: 'USD',
    state: 'open',
    payment_state: 'captured',
    fulfillment_state: 'unfulfilled',
    return_state: 'none',
    subtotal: '1000',
    shipping_total: '500',
    tax_total: '100',
    total: '1600',
    attempt_id: `att_${Math.random().toString(36).slice(2)}`,
    placed_at: '2030-01-01T00:00:00.000Z',
    customer_id: null,
    email: null,
    email_normalized: '',
    email_hash: '',
    discount_total: null,
    discount_code: null,
    ship_to: { first_name: 'Ada', last_name: 'Lovelace', line1: '10 Downing St', city: 'London', country: 'GB' },
    billing_address: null,
    ...overrides,
  });
  for (const line of lines) {
    await h.seed('order_lines', {
      order_id: order.id,
      variant_id: 'v1',
      title: 'Mug',
      sku: 'MUG-1',
      unit_price: '1000',
      quantity: 1,
      line_total: '1000',
      tax_class: 'standard',
      tax_lines: [],
      currency: 'USD',
      ...line,
    });
  }
  return order;
}

describe('customer order services', () => {
  it('lists only the customer orders, newest first, never a draft, and honors limit and cursor', async () => {
    const h = harness();
    const o1 = await seedOrder(h, { customer_id: 'c1', number: 'TEST-000001', attempt_id: 'a1' });
    await seedOrder(h, { customer_id: 'c1', state: 'draft', number: null, attempt_id: 'draft:k1', placed_at: null });
    await seedOrder(h, { customer_id: 'c2', number: 'TEST-000002', attempt_id: 'a2' });
    const o3 = await seedOrder(h, { customer_id: 'c1', number: 'TEST-000003', attempt_id: 'a3' });
    const o4 = await seedOrder(h, {
      customer_id: 'c1',
      number: 'TEST-000004',
      attempt_id: 'a4',
      discount_total: '200',
      discount_code: 'SAVE2',
    });

    const first = (await listByCustomer(h.sdk, { customer_id: 'c1', limit: 2 })) as {
      items: Array<Record<string, unknown>>;
      next_cursor: string | null;
    };
    assert.deepEqual(
      first.items.map((item) => item.id),
      [o4.id, o3.id],
    );
    assert.ok(typeof first.next_cursor === 'string');
    assert.deepEqual(Object.keys(first.items[0]).sort(), [
      'currency',
      'discount_code',
      'discount_total',
      'fulfillment_state',
      'id',
      'number',
      'payment_state',
      'placed_at',
      'shipping_total',
      'state',
      'subtotal',
      'tax_total',
      'total',
    ]);
    assert.equal(first.items[0].discount_total, '200');
    assert.equal(first.items[0].discount_code, 'SAVE2');
    assert.equal(first.items[1].discount_total, '0');
    assert.equal(first.items[1].discount_code, null);

    const rest = (await listByCustomer(h.sdk, {
      customer_id: 'c1',
      limit: 2,
      cursor: first.next_cursor,
    })) as { items: Array<Record<string, unknown>>; next_cursor: string | null };
    assert.deepEqual(
      rest.items.map((item) => item.id),
      [o1.id],
    );
    assert.equal(rest.next_cursor, null);
  });

  it('answers not_found for a foreign order, a draft and an unknown id with one message', async () => {
    const h = harness();
    const foreign = await seedOrder(h, { customer_id: 'c2', number: 'TEST-000010', attempt_id: 'af' });
    const draft = await seedOrder(h, {
      customer_id: 'c1',
      state: 'draft',
      number: null,
      attempt_id: 'draft:d1',
      placed_at: null,
    });

    const errors: Array<{ code?: string; message?: string }> = [];
    for (const orderId of [foreign.id, draft.id, 'missing-order']) {
      await assert.rejects(
        getOrderForCustomer(h.sdk, { customer_id: 'c1', order_id: orderId }),
        (err: { code?: string; message?: string }) => {
          errors.push({ code: err.code, message: err.message });
          return err.code === 'not_found';
        },
      );
    }
    assert.deepEqual(new Set(errors.map((e) => e.message)).size, 1);
  });

  it('returns allow-listed order details and reads a legacy null discount as 0', async () => {
    const h = harness();
    const hash = createHash('sha256').update('buyer@example.test').digest('hex');
    const legacy = await seedOrder(
      h,
      {
        customer_id: 'c1',
        number: 'TEST-000020',
        attempt_id: 'alegacy',
        email: 'Buyer@Example.test',
        email_normalized: 'buyer@example.test',
        email_hash: hash,
        discount_total: null,
        discount_code: null,
      },
      [{ title: 'Kettle', sku: 'KTL-1', unit_price: '1000', quantity: 1, line_total: '1000', currency: 'USD' }],
    );

    const out = (await getOrderForCustomer(h.sdk, { customer_id: 'c1', order_id: legacy.id })) as {
      order: Record<string, unknown>;
    };
    const order = out.order;
    assert.equal(order.discount_total, '0');
    assert.equal(order.discount_code, null);
    assert.equal(order.email, 'Buyer@Example.test');
    assert.equal(order.provider_ref, undefined);
    assert.equal(order.attempt_id, undefined);
    assert.equal(order.exchange_rate, undefined);
    assert.equal(order.snapshot_version, undefined);
    assert.equal(order.email_normalized, undefined);
    assert.equal(order.email_hash, undefined);
    assert.deepEqual(Object.keys(order).sort(), [
      'billing_address',
      'currency',
      'discount_code',
      'discount_total',
      'email',
      'fulfillment_state',
      'id',
      'lines',
      'number',
      'payment_state',
      'placed_at',
      'ship_to',
      'shipping_total',
      'state',
      'subtotal',
      'tax_total',
      'total',
    ]);
    assert.deepEqual(order.lines, [
      { title: 'Kettle', sku: 'KTL-1', unit_price: '1000', quantity: 1, line_total: '1000', currency: 'USD' },
    ]);
  });

  it('refuses unknown keys or invalid limit with bad_input', async () => {
    const h = harness();
    await assert.rejects(listByCustomer(h.sdk, { customer_id: 'c1', extra: true }), { code: 'bad_input' });
    await assert.rejects(listByCustomer(h.sdk, { customer_id: 'c1', limit: 51 }), { code: 'bad_input' });
    await assert.rejects(getOrderForCustomer(h.sdk, { customer_id: 'c1', order_id: 'o1', extra: 1 }), {
      code: 'bad_input',
    });
  });
});

function paymentSlot(options: { failVoid?: boolean } = {}) {
  const calls: Array<{ handler: string; input: Record<string, unknown> }> = [];
  return {
    calls,
    handlers: {
      refund(input: Record<string, unknown>) {
        calls.push({ handler: 'refund', input });
        return { status: 'refunded', refunded: String(input.amount) };
      },
      voidPayment(input: Record<string, unknown>) {
        calls.push({ handler: 'voidPayment', input });
        if (options.failVoid) throw Object.assign(new Error('void rejected'), { code: 'unavailable' });
        return { status: 'canceled' };
      },
    },
  };
}

function customerServices(overrides: { customer?: Record<string, unknown> } = {}) {
  return {
    get_customer: async ({ customer_id }: Record<string, unknown>) => ({
      customer: {
        id: customer_id,
        email: 'Buyer@Example.test',
        status: 'active',
        email_verified_at: '2030-01-01T00:00:00.000Z',
        ...overrides.customer,
      },
    }),
    validate_address: async ({ address }: Record<string, unknown>) => {
      const a = (address ?? {}) as Record<string, unknown>;
      return {
        address: {
          first_name: String(a.first_name ?? 'Ada'),
          last_name: String(a.last_name ?? 'Lovelace'),
          company: a.company ?? null,
          line1: String(a.line1 ?? '10 Downing St'),
          line2: a.line2 ?? null,
          city: String(a.city ?? 'London'),
          region: a.region ?? null,
          postal_code: String(a.postal_code ?? 'SW1A 2AA'),
          country: String(a.country ?? 'GB').toUpperCase(),
          phone: a.phone ?? null,
        },
        formatted: `${String(a.line1 ?? '10 Downing St')}\n${String(a.city ?? 'London')}`,
      };
    },
  };
}

describe('claim_guest_orders', () => {
  it('refuses unverified, inactive, and mismatched email customers', async () => {
    const hUnverified = harness({
      services: { customers: customerServices({ customer: { email_verified_at: null } }) },
    });
    await assert.rejects(
      claimGuestOrders(hUnverified.sdk, { customer_id: 'c1', email: 'buyer@example.test' }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'forbidden' && err.details?.reason === 'email_not_verified',
    );

    const hInactive = harness({
      services: { customers: customerServices({ customer: { status: 'disabled' } }) },
    });
    await assert.rejects(
      claimGuestOrders(hInactive.sdk, { customer_id: 'c1', email: 'buyer@example.test' }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'forbidden' && err.details?.reason === 'email_not_verified',
    );

    const hMismatch = harness({ services: { customers: customerServices() } });
    await assert.rejects(
      claimGuestOrders(hMismatch.sdk, { customer_id: 'c1', email: 'other@example.test' }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'forbidden' && err.details?.reason === 'email_mismatch',
    );
  });

  it('claims matching guest non-draft orders once through applyOrderChange', async () => {
    const h = harness({ services: { customers: customerServices() } });
    const hash = createHash('sha256').update('buyer@example.test').digest('hex');
    const guest1 = await seedOrder(h, {
      customer_id: null,
      email: 'Buyer@Example.test',
      email_normalized: 'buyer@example.test',
      email_hash: hash,
      attempt_id: 'att-g1',
      number: 'TEST-000101',
    });
    const draft = await seedOrder(h, {
      customer_id: null,
      state: 'draft',
      number: null,
      placed_at: null,
      email: 'buyer@example.test',
      email_normalized: 'buyer@example.test',
      email_hash: hash,
      attempt_id: 'draft:g2',
    });
    const owned = await seedOrder(h, {
      customer_id: 'c-other',
      email_normalized: 'buyer@example.test',
      email_hash: hash,
      attempt_id: 'att-owned',
      number: 'TEST-000102',
    });

    h.orderWrites.length = 0;
    const first = await claimGuestOrders(h.sdk, { customer_id: 'c1', email: '  buyer@example.test ' });
    assert.deepEqual(first, { claimed_count: 1, order_ids: [guest1.id] });
    const writes = h.orderWrites.filter(
      (w) => w.op === 'insert' || w.op === 'update' || w.op === 'delete' || w.op === 'batch',
    );
    assert.ok(writes.length > 0 && writes.every((w) => w.via === 'applyOrderChange'));
    assert.equal((await h.sdk.data.get({ table: 'orders', id: guest1.id })).customer_id, 'c1');
    assert.equal((await h.sdk.data.get({ table: 'orders', id: draft.id })).customer_id, null);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: owned.id })).customer_id, 'c-other');

    const changes = (await h.sdk.data.list({ table: 'order_changes', where: { order_id: guest1.id } })).items;
    assert.equal(changes.length, 1);
    assert.equal(changes[0].kind, 'claimed');

    const second = await claimGuestOrders(h.sdk, { customer_id: 'c1', email: 'buyer@example.test' });
    assert.deepEqual(second, { claimed_count: 0, order_ids: [] });
  });
});

describe('update_order_contact', () => {
  it('updates email, normalized email, hash and ship_to with field-name-only change summary', async () => {
    const h = harness({ services: { customers: customerServices() } });
    const order = await seedOrder(h, {
      customer_id: 'c1',
      email: 'old@example.test',
      email_normalized: 'old@example.test',
      email_hash: createHash('sha256').update('old@example.test').digest('hex'),
      ship_to: { country: 'GB', line1: 'Old St', city: 'London' },
      attempt_id: 'att-edit-1',
    });

    const out = await updateOrderContact(h.sdk, {
      order_id: order.id,
      customer_id: 'c1',
      actor: 'customer:c1',
      email: '  New.Person@Example.TEST ',
      ship_to: { first_name: 'Ada', last_name: 'Lovelace', line1: '221B Baker St', city: 'London', country: 'GB' },
      billing_address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '10 Downing St',
        city: 'London',
        country: 'GB',
      },
    });
    assert.deepEqual(out, { updated: true });

    const fresh = await h.sdk.data.get({ table: 'orders', id: order.id });
    assert.equal(fresh.email, 'new.person@example.test');
    assert.equal(fresh.email_normalized, 'new.person@example.test');
    assert.equal(fresh.email_hash, createHash('sha256').update('new.person@example.test').digest('hex'));
    assert.equal((fresh.ship_to as Record<string, unknown>).line1, '221B Baker St');
    assert.equal((fresh.billing_address as Record<string, unknown>).line1, '10 Downing St');

    const changes = (await h.sdk.data.list({ table: 'order_changes', where: { order_id: order.id } })).items;
    assert.equal(changes.length, 1);
    assert.equal(changes[0].kind, 'contact_updated');
    const summaryText = JSON.stringify(changes[0].summary);
    assert.ok(!summaryText.includes('new.person@example.test'));
    assert.ok(!summaryText.includes('221B Baker St'));
    assert.ok(!summaryText.includes('10 Downing St'));
    assert.deepEqual((changes[0].summary as { fields: string[] }).fields.sort(), [
      'billing_address',
      'email',
      'ship_to',
    ]);

    const unchanged = await updateOrderContact(h.sdk, {
      order_id: order.id,
      actor: 'staff:1',
    });
    assert.deepEqual(unchanged, { updated: false });
  });

  it('refuses country changes, non-editable orders, and foreign customers', async () => {
    const h = harness({ services: { customers: customerServices() } });
    const openOrder = await seedOrder(h, { customer_id: 'c1', ship_to: { country: 'GB' }, attempt_id: 'att-c1' });
    const fulfilledOrder = await seedOrder(h, {
      customer_id: 'c1',
      fulfillment_state: 'fulfilled',
      attempt_id: 'att-c2',
    });
    const canceledOrder = await seedOrder(h, { customer_id: 'c1', state: 'canceled', attempt_id: 'att-c3' });

    await assert.rejects(
      updateOrderContact(h.sdk, {
        order_id: openOrder.id,
        actor: 'staff',
        ship_to: { first_name: 'A', last_name: 'B', line1: '1 Main', city: 'NY', country: 'US' },
      }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'conflict' && err.details?.reason === 'country_change_not_supported',
    );
    await assert.rejects(
      updateOrderContact(h.sdk, { order_id: fulfilledOrder.id, actor: 'staff', email: 'x@example.test' }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'conflict' && err.details?.reason === 'order_not_editable',
    );
    await assert.rejects(
      updateOrderContact(h.sdk, { order_id: canceledOrder.id, actor: 'staff', email: 'x@example.test' }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'conflict' && err.details?.reason === 'order_not_editable',
    );
    await assert.rejects(
      updateOrderContact(h.sdk, {
        order_id: openOrder.id,
        customer_id: 'wrong-customer',
        actor: 'c',
        email: 'x@example.test',
      }),
      { code: 'not_found' },
    );
  });
});

describe('refund_order', () => {
  it('refunds through refundOrder, replays safely, rejects over-refunds and never calls inventory', async () => {
    const slot = paymentSlot();
    let inventoryCalled = false;
    const h = harness({
      slots: { prov: slot.handlers },
      services: {
        inventory: {
          release: () => {
            inventoryCalled = true;
            return {};
          },
          restock: () => {
            inventoryCalled = true;
            return {};
          },
        },
      },
    });
    const order = await seedOrder(h, { total: '1000', payment_state: 'captured', attempt_id: 'att-ref-1' });
    await h.seed('payments', {
      order_id: order.id,
      tender: 0,
      provider: 'prov',
      kind: 'authorization',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_1',
      op_key: 'auth:att-ref-1',
    });
    await h.seed('payments', {
      order_id: order.id,
      tender: 0,
      provider: 'prov',
      kind: 'capture',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_1',
      op_key: 'cap:att-ref-1',
    });

    const first = await refundOrderService(h.sdk, {
      order_id: order.id,
      amount: '400',
      refund_key: 'rf-1',
      actor: 'staff:1',
    });
    assert.deepEqual(first, { refunded: '400', replayed: false, parts: [{ tender: 0, amount: '400' }] });

    const replay = await refundOrderService(h.sdk, {
      order_id: order.id,
      amount: '400',
      refund_key: 'rf-1',
      actor: 'staff:1',
    });
    assert.deepEqual(replay, { refunded: '400', replayed: true, parts: [{ tender: 0, amount: '400' }] });
    assert.equal(slot.calls.length, 1);

    await assert.rejects(
      refundOrderService(h.sdk, { order_id: order.id, amount: '700', refund_key: 'rf-2', actor: 'staff:1' }),
      { code: 'bad_input' },
    );
    assert.equal(inventoryCalled, false);
  });
});

describe('cancel_order', () => {
  it('restocks committed non-backorder lines once with cancel ref and reason, and skips replay', async () => {
    const slot = paymentSlot();
    const restocks: Array<Record<string, unknown>> = [];
    const releases: Array<Record<string, unknown>> = [];
    const h = harness({
      slots: { prov: slot.handlers },
      services: {
        inventory: {
          release: async (input) => {
            releases.push(input);
            return {
              attempt_id: input.attempt_id,
              state: 'committed',
              expires_at: null,
              lines: [
                { variant_id: 'v1', location_id: 'l1', quantity: 2, backorder: false },
                { variant_id: 'v-split', location_id: 'l1', quantity: 1, backorder: false },
                { variant_id: 'v-split', location_id: 'l2', quantity: 3, backorder: false },
                { variant_id: 'v-bo', location_id: 'l1', quantity: 4, backorder: true },
              ],
            };
          },
          restock: async (input) => {
            restocks.push(input);
            return { restocked: true, replayed: false };
          },
        },
      },
    });
    const order = await seedOrder(h, { total: '1000', payment_state: 'captured', attempt_id: 'att-can-1' }, [
      { variant_id: 'v1', sku: 'S1' },
      { variant_id: 'v-split', sku: 'S2' },
      { variant_id: 'v-bo', sku: 'S3' },
    ]);
    const lines = (await h.sdk.data.list({ table: 'order_lines', where: { order_id: order.id } })).items;
    const l1 = lines.find((l) => l.variant_id === 'v1')?.id;
    const lSplit = lines.find((l) => l.variant_id === 'v-split')?.id;
    await h.seed('payments', {
      order_id: order.id,
      tender: 0,
      provider: 'prov',
      kind: 'authorization',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_1',
      op_key: 'auth:can-1',
    });
    await h.seed('payments', {
      order_id: order.id,
      tender: 0,
      provider: 'prov',
      kind: 'capture',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_1',
      op_key: 'cap:can-1',
    });

    h.orderWrites.length = 0;
    const out = (await cancelOrder(h.sdk, { order_id: order.id, actor: 'staff', reason: 'buyer changed mind' })) as {
      canceled: boolean;
      replayed: boolean;
      inventory: { released: boolean; restocked: Array<{ ref: string }> };
    };
    assert.equal(out.canceled, true);
    assert.equal(out.replayed, false);
    assert.equal(out.inventory.released, false);
    assert.deepEqual(restocks, [
      { variant_id: 'v1', location_id: 'l1', quantity: 2, ref: `cancel:${order.id}:${l1}`, reason: 'cancel' },
      {
        variant_id: 'v-split',
        location_id: 'l1',
        quantity: 1,
        ref: `cancel:${order.id}:${lSplit}:l1`,
        reason: 'cancel',
      },
      {
        variant_id: 'v-split',
        location_id: 'l2',
        quantity: 3,
        ref: `cancel:${order.id}:${lSplit}:l2`,
        reason: 'cancel',
      },
    ]);
    const fresh = await h.sdk.data.get({ table: 'orders', id: order.id });
    assert.equal(fresh.state, 'canceled');
    assert.equal(fresh.fulfillment_state, 'canceled');
    assert.equal(fresh.payment_state, 'refunded');
    const writes = h.orderWrites.filter(
      (w) => w.op === 'insert' || w.op === 'update' || w.op === 'delete' || w.op === 'batch',
    );
    assert.ok(writes.length > 0 && writes.every((w) => w.via === 'applyOrderChange'));

    const replay = await cancelOrder(h.sdk, { order_id: order.id, actor: 'staff' });
    assert.deepEqual(replay, { canceled: true, replayed: true, inventory: null });
    assert.equal(releases.length, 1);
    assert.equal(restocks.length, 3);
  });

  it('voids an authorized-only order and releases a pending order without calling restock', async () => {
    const slot = paymentSlot();
    let restockCalls = 0;
    const h = harness({
      slots: { prov: slot.handlers },
      services: {
        inventory: {
          release: async (input) => ({
            attempt_id: input.attempt_id,
            state: 'released',
            expires_at: null,
            lines: [{ variant_id: 'v1', location_id: 'l1', quantity: 1, backorder: false }],
          }),
          restock: async () => {
            restockCalls += 1;
            return { restocked: true, replayed: false };
          },
        },
      },
    });
    const authOnly = await seedOrder(h, { state: 'open', payment_state: 'authorized', attempt_id: 'att-auth' });
    await h.seed('payments', {
      order_id: authOnly.id,
      tender: 0,
      provider: 'prov',
      kind: 'authorization',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_auth',
      op_key: 'auth:att-auth',
    });

    const outAuth = (await cancelOrder(h.sdk, { order_id: authOnly.id, actor: 'staff' })) as {
      canceled: boolean;
      inventory: { released: boolean; restocked: unknown[] };
    };
    assert.equal(outAuth.canceled, true);
    assert.equal(outAuth.inventory.released, true);
    assert.deepEqual(outAuth.inventory.restocked, []);
    const freshAuth = await h.sdk.data.get({ table: 'orders', id: authOnly.id });
    assert.equal(freshAuth.state, 'canceled');
    assert.equal(freshAuth.payment_state, 'voided');
    assert.equal(slot.calls.filter((c) => c.handler === 'voidPayment').length, 1);

    const pendingOrder = await seedOrder(h, { state: 'pending', payment_state: 'not_paid', attempt_id: 'att-pend' });
    const outPending = (await cancelOrder(h.sdk, { order_id: pendingOrder.id, actor: 'customer:1' })) as {
      canceled: boolean;
      inventory: { released: boolean; restocked: unknown[] };
    };
    assert.equal(outPending.canceled, true);
    assert.equal(outPending.inventory.released, true);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: pendingOrder.id })).state, 'canceled');
    assert.equal(restockCalls, 0);
  });

  it('refuses a partially fulfilled order without releasing or restocking', async () => {
    let releaseCalls = 0;
    let restockCalls = 0;
    const h = harness({
      services: {
        inventory: {
          release: async () => {
            releaseCalls += 1;
            return { attempt_id: 'x', state: 'committed', expires_at: null, lines: [] };
          },
          restock: async () => {
            restockCalls += 1;
            return { restocked: true, replayed: false };
          },
        },
      },
    });
    const partial = await seedOrder(h, {
      state: 'open',
      payment_state: 'captured',
      fulfillment_state: 'partially_fulfilled',
      attempt_id: 'att-pf',
    });
    await assert.rejects(
      async () => cancelOrder(h.sdk, { order_id: partial.id, actor: 'staff' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        assert.equal((error as { details?: { reason?: string } }).details?.reason, 'order_fulfilled');
        return true;
      },
    );
    assert.equal(releaseCalls, 0);
    assert.equal(restockCalls, 0);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: partial.id })).fulfillment_state, 'partially_fulfilled');
  });

  it('refuses fulfilled or partially captured orders and recovers when restock fails then retries', async () => {
    const slot = paymentSlot();
    let failRestock = true;
    const restockedRefs = new Set<string>();
    const h = harness({
      slots: { prov: slot.handlers },
      services: {
        inventory: {
          release: async (input) => ({
            attempt_id: input.attempt_id,
            state: 'committed',
            expires_at: null,
            lines: [
              { variant_id: 'v1', location_id: 'l1', quantity: 1, backorder: false },
              { variant_id: 'v2', location_id: 'l1', quantity: 1, backorder: false },
            ],
          }),
          restock: async (input) => {
            const ref = String(input.ref);
            if (failRestock && ref.includes(':')) {
              if (restockedRefs.size >= 1) {
                throw Object.assign(new Error('inventory unavailable'), { code: 'internal_error' });
              }
            }
            const replayed = restockedRefs.has(ref);
            restockedRefs.add(ref);
            return { restocked: true, replayed };
          },
        },
      },
    });
    const fulfilled = await seedOrder(h, { fulfillment_state: 'fulfilled', attempt_id: 'att-f' });
    await assert.rejects(
      async () => cancelOrder(h.sdk, { order_id: fulfilled.id, actor: 'staff' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        assert.equal((error as { details?: { reason?: string } }).details?.reason, 'order_fulfilled');
        return true;
      },
    );

    const partial = await seedOrder(h, { payment_state: 'partially_captured', attempt_id: 'att-pc' });
    await h.seed('payments', {
      order_id: partial.id,
      tender: 0,
      provider: 'prov',
      kind: 'authorization',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_pc',
      op_key: 'auth:att-pc',
    });
    await h.seed('payments', {
      order_id: partial.id,
      tender: 0,
      provider: 'prov',
      kind: 'capture',
      amount: '400',
      status: 'succeeded',
      provider_ref: 'ps_pc',
      op_key: 'cap:att-pc',
    });
    await assert.rejects(
      cancelOrder(h.sdk, { order_id: partial.id, actor: 'staff' }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'conflict' && err.details?.reason === 'partially_captured',
    );

    const retryable = await seedOrder(h, { state: 'open', payment_state: 'authorized', attempt_id: 'att-retry' }, [
      { variant_id: 'v1', sku: 'S1' },
      { variant_id: 'v2', sku: 'S2' },
    ]);
    await h.seed('payments', {
      order_id: retryable.id,
      tender: 0,
      provider: 'prov',
      kind: 'authorization',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_r',
      op_key: 'auth:att-retry',
    });

    await assert.rejects(cancelOrder(h.sdk, { order_id: retryable.id, actor: 'staff' }), { code: 'internal_error' });
    const midOrder = await h.sdk.data.get({ table: 'orders', id: retryable.id });
    assert.equal(midOrder.state, 'open');

    failRestock = false;
    const finished = await cancelOrder(h.sdk, { order_id: retryable.id, actor: 'staff' });
    assert.equal((finished as { canceled: boolean }).canceled, true);
    const endOrder = await h.sdk.data.get({ table: 'orders', id: retryable.id });
    assert.equal(endOrder.state, 'canceled');
    assert.equal(endOrder.payment_state, 'voided');
    assert.equal(slot.calls.filter((c) => c.handler === 'voidPayment').length, 1);
  });
});

describe('staff, notification, and document order views', () => {
  it('get_order_for_staff returns allow-listed staff fields for guest and draft orders without ownership check', async () => {
    const h = harness();
    const guest = await seedOrder(h, { customer_id: null, state: 'open' }, [
      { variant_id: 'v1', sku: 'S1', quantity: 3 },
    ]);
    const draft = await seedOrder(h, { customer_id: 'c1', state: 'draft', number: null, placed_at: null });

    const out = (await getOrderForStaff(h.sdk, { order_id: guest.id })) as { order: Record<string, unknown> };
    assert.deepEqual(Object.keys(out.order).sort(), [
      'currency',
      'customer_id',
      'fulfillment_state',
      'id',
      'lines',
      'number',
      'payment_state',
      'state',
    ]);
    assert.equal(out.order.customer_id, null);
    const lines = out.order.lines as Array<Record<string, unknown>>;
    assert.equal(lines.length, 1);
    assert.deepEqual(Object.keys(lines[0]).sort(), ['id', 'quantity', 'sku', 'title', 'variant_id']);
    assert.equal('provider_ref' in out.order, false);
    assert.equal('attempt_id' in out.order, false);
    assert.equal('exchange_rate' in out.order, false);
    assert.equal('snapshot_version' in out.order, false);

    const draftOut = (await getOrderForStaff(h.sdk, { order_id: draft.id })) as { order: Record<string, unknown> };
    assert.equal(draftOut.order.state, 'draft');

    await assert.rejects(getOrderForStaff(h.sdk, { order_id: 'missing' }), { code: 'not_found' });
  });

  it('list_order_changes orders oldest first, skips contact_index rows, and paginates', async () => {
    const h = harness();
    const order = await seedOrder(h, {});
    await h.seed('order_changes', {
      order_id: order.id,
      seq: 1,
      kind: 'placed',
      summary: {},
      actor: 'system',
      at: '2030-01-01T00:00:00.000Z',
    });
    await h.seed('order_changes', {
      order_id: order.id,
      seq: 2,
      kind: 'contact_index',
      summary: { fields: ['email_normalized', 'email_hash'] },
      actor: 'system',
      at: '2030-01-01T00:01:00.000Z',
    });
    await h.seed('order_changes', {
      order_id: order.id,
      seq: 3,
      kind: 'transition',
      summary: { dimension: 'fulfillment', from: 'unfulfilled', to: 'fulfilled' },
      actor: 'staff:1',
      at: '2030-01-01T00:02:00.000Z',
    });

    const page1 = (await listOrderChanges(h.sdk, { order_id: order.id, limit: 2 })) as {
      items: Array<Record<string, unknown>>;
      next_cursor: string | null;
    };
    assert.deepEqual(
      page1.items.map((item) => item.seq),
      [1],
    );
    assert.deepEqual(Object.keys(page1.items[0]).sort(), ['actor', 'at', 'created_at', 'id', 'kind', 'seq', 'summary']);
    assert.ok(page1.next_cursor);

    const page2 = (await listOrderChanges(h.sdk, {
      order_id: order.id,
      limit: 2,
      cursor: page1.next_cursor,
    })) as { items: Array<Record<string, unknown>>; next_cursor: string | null };
    assert.deepEqual(
      page2.items.map((item) => item.seq),
      [3],
    );
    assert.equal(page2.next_cursor, null);

    await assert.rejects(listOrderChanges(h.sdk, { order_id: 'missing' }), { code: 'not_found' });
  });

  it('get_order_notification_view returns exact template keys without billing or internal fields', async () => {
    const h = harness();
    const order = await seedOrder(
      h,
      {
        email: null,
        customer_id: null,
        ship_to: {
          first_name: 'Ada',
          last_name: 'Lovelace',
          line1: '10 Downing St',
          line2: 'Suite 2',
          city: 'London',
          region: 'LDN',
          postal_code: 'SW1A 2AA',
          country: 'GB',
          phone: '+441234',
          formatted: '10 Downing St',
        },
        billing_address: { line1: 'Secret Billing St', country: 'GB' },
      },
      [{ title: 'Mug', sku: 'MUG-1', quantity: 2, unit_price: '500', line_total: '1000' }],
    );

    const out = (await getOrderNotificationView(h.sdk, { order_id: order.id })) as { order: Record<string, unknown> };
    assert.deepEqual(Object.keys(out.order).sort(), [
      'currency',
      'customer_id',
      'email',
      'id',
      'lines',
      'number',
      'placed_at',
      'ship_to',
      'shipping_total',
      'subtotal',
      'tax_total',
      'total',
    ]);
    assert.deepEqual(Object.keys(out.order.ship_to as Record<string, unknown>).sort(), [
      'city',
      'country',
      'first_name',
      'last_name',
      'line1',
      'line2',
      'postal_code',
      'region',
    ]);
    assert.equal('billing_address' in out.order, false);
    assert.equal('provider_ref' in out.order, false);
    assert.equal('attempt_id' in out.order, false);
    assert.deepEqual(out.order.lines, [
      { title: 'Mug', sku: 'MUG-1', quantity: 2, unit_price: '500', line_total: '1000' },
    ]);
    await assert.rejects(getOrderNotificationView(h.sdk, { order_id: 'missing' }), { code: 'not_found' });
  });

  it('get_order_document_view returns exact invoicing/returns view with legacy discount null as 0', async () => {
    const h = harness();
    const order = await seedOrder(
      h,
      {
        series: 'order_test',
        number: 'TEST-000900',
        is_test: true,
        discount_total: null,
        discount_code: null,
        ship_to: {
          first_name: 'Ada',
          last_name: 'Lovelace',
          company: 'Analytical',
          line1: '10 Downing St',
          city: 'London',
          country: 'GB',
          formatted: 'drop me',
        },
        billing_address: null,
      },
      [
        {
          variant_id: 'v1',
          title: 'Mug',
          sku: 'MUG-1',
          quantity: 1,
          unit_price: '1000',
          line_total: '1000',
          currency: 'USD',
          tax_lines: [{ name: 'VAT', jurisdiction: 'GB', rate_bps: 2000, tax: '200', rounding: 'half_up', extra: 1 }],
        },
      ],
    );

    const out = (await getOrderDocumentView(h.sdk, { order_id: order.id })) as { order: Record<string, unknown> };
    assert.deepEqual(Object.keys(out.order).sort(), [
      'billing_address',
      'currency',
      'customer_id',
      'discount_code',
      'discount_total',
      'email',
      'fulfillment_state',
      'id',
      'is_test',
      'lines',
      'number',
      'payment_state',
      'placed_at',
      'series',
      'ship_to',
      'shipping_total',
      'state',
      'subtotal',
      'tax_total',
      'total',
    ]);
    assert.equal(out.order.discount_total, '0');
    assert.equal(out.order.discount_code, null);
    assert.equal(out.order.billing_address, null);
    assert.equal('formatted' in (out.order.ship_to as Record<string, unknown>), false);
    const lines = out.order.lines as Array<Record<string, unknown>>;
    assert.equal(lines.length, 1);
    assert.deepEqual(Object.keys(lines[0]).sort(), [
      'currency',
      'id',
      'line_total',
      'quantity',
      'sku',
      'tax_lines',
      'title',
      'unit_price',
      'variant_id',
    ]);
    assert.deepEqual(lines[0].tax_lines, [
      { name: 'VAT', jurisdiction: 'GB', rate_bps: 2000, tax: '200', rounding: 'half_up' },
    ]);
    await assert.rejects(getOrderDocumentView(h.sdk, { order_id: 'missing' }), { code: 'not_found' });
  });
});

describe('fulfillment and return state services', () => {
  it('set_fulfillment_state transitions, replays idempotently, and triggers on_fulfillment capture safely', async () => {
    const h = harness({
      settings: { capture_mode: 'on_fulfillment' },
      slots: {
        prov: {
          capture() {
            throw Object.assign(new Error('gateway down'), { code: 'unavailable' });
          },
        },
      },
    });
    const order = await seedOrder(h, { state: 'open', payment_state: 'authorized', fulfillment_state: 'unfulfilled' });
    await h.seed('payments', {
      order_id: order.id,
      tender: 0,
      provider: 'prov',
      kind: 'authorization',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_1',
      op_key: 'auth:1',
    });

    h.orderWrites.length = 0;
    const fulfilled = (await setFulfillmentState(h.sdk, {
      order_id: order.id,
      to: 'fulfilled',
      actor: 'fulfillment:1',
    })) as { order: Record<string, unknown>; previous: string; replayed: boolean; capture: { captured: boolean } };
    assert.equal(fulfilled.previous, 'unfulfilled');
    assert.equal(fulfilled.replayed, false);
    assert.equal(fulfilled.order.fulfillment_state, 'fulfilled');
    assert.deepEqual(fulfilled.capture, { captured: false });

    const writes = h.orderWrites.filter(
      (w) => w.op === 'insert' || w.op === 'update' || w.op === 'delete' || w.op === 'batch',
    );
    assert.ok(writes.length > 0 && writes.every((w) => w.via === 'applyOrderChange'));

    const replay = (await setFulfillmentState(h.sdk, {
      order_id: order.id,
      to: 'fulfilled',
      actor: 'fulfillment:1',
    })) as { replayed: boolean; capture: unknown };
    assert.equal(replay.replayed, true);
    assert.equal(replay.capture, null);
    assert.equal(h.count('order_changes'), 1);

    await setFulfillmentState(h.sdk, { order_id: order.id, to: 'shipped', actor: 'fulfillment:1' });
    await setFulfillmentState(h.sdk, { order_id: order.id, to: 'delivered', actor: 'fulfillment:1' });

    await assert.rejects(
      setFulfillmentState(h.sdk, { order_id: order.id, to: 'unfulfilled', actor: 'fulfillment:1' }),
      (err: { code?: string; details?: { from?: string; to?: string; allowed?: unknown[] } }) =>
        err.code === 'conflict' && err.details?.from === 'delivered' && err.details?.to === 'unfulfilled',
    );
    await assert.rejects(setFulfillmentState(h.sdk, { order_id: order.id, to: 'Bad State!', actor: 'a' }), {
      code: 'bad_input',
    });

    const canceled = await seedOrder(h, { state: 'canceled', fulfillment_state: 'canceled' });
    await assert.rejects(
      setFulfillmentState(h.sdk, { order_id: canceled.id, to: 'fulfilled', actor: 'a' }),
      (err: { code?: string; details?: { reason?: string } }) =>
        err.code === 'conflict' && err.details?.reason === 'order_not_open',
    );
  });

  it('set_return_state uses union of active return states, records return_id, and rejects illegal moves', async () => {
    const baseOnly = harness();
    const orderBase = await seedOrder(baseOnly, { state: 'completed' });
    await assert.rejects(
      setReturnState(baseOnly.sdk, { order_id: orderBase.id, to: 'requested', actor: 'returns:1', return_id: 'ret_1' }),
      (err: { code?: string; details?: { from?: string; to?: string; allowed?: unknown[] } }) =>
        err.code === 'conflict' &&
        err.details?.from === 'none' &&
        err.details?.to === 'requested' &&
        Array.isArray(err.details?.allowed) &&
        err.details.allowed.length === 0,
    );

    const returnsManifest = {
      name: 'returns',
      states: {
        return: {
          add: ['requested', 'approved'],
          transitions: [
            { from: 'none', to: 'requested' },
            { from: 'requested', to: 'approved' },
          ],
        },
      },
    };
    const h = memorySdk({ plugin: 'orders', manifests: [manifest, returnsManifest] });
    const order = await seedOrder(h, { state: 'completed', return_state: 'none' });

    const r1 = (await setReturnState(h.sdk, {
      order_id: order.id,
      to: 'requested',
      actor: 'returns:1',
      return_id: 'ret_1',
    })) as { order: { id: string; return_state: string }; previous: string; replayed: boolean };
    assert.deepEqual(r1, { order: { id: order.id, return_state: 'requested' }, previous: 'none', replayed: false });

    const replay = await setReturnState(h.sdk, {
      order_id: order.id,
      to: 'requested',
      actor: 'returns:1',
      return_id: 'ret_1',
    });
    assert.deepEqual(replay, {
      order: { id: order.id, return_state: 'requested' },
      previous: 'requested',
      replayed: true,
    });
    assert.equal(h.count('order_changes'), 1);

    await setReturnState(h.sdk, { order_id: order.id, to: 'approved', actor: 'returns:1', return_id: 'ret_1' });
    const changes = (await h.sdk.data.list({ table: 'order_changes', where: { order_id: order.id } })).items;
    assert.equal((changes[0].summary as { return_id?: string }).return_id, 'ret_1');

    await assert.rejects(
      setReturnState(h.sdk, { order_id: order.id, to: 'none', actor: 'returns:1', return_id: 'ret_1' }),
      { code: 'conflict' },
    );
    await assert.rejects(
      setReturnState(h.sdk, { order_id: order.id, to: 'BAD STATE', actor: 'returns:1', return_id: 'ret_1' }),
      { code: 'bad_input' },
    );
  });

  it('manifest declares distinct handler names for routes and services', () => {
    const routeHandlers = new Set(manifest.routes.map((route: { handler: string }) => route.handler));
    for (const service of manifest.services as Array<{ handler: string }>) {
      assert.equal(routeHandlers.has(service.handler), false, `${service.handler} shared by route and service`);
    }
  });
});

describe('list_by_email_hash', () => {
  it('lists matching orders excluding drafts and refuses a bad hash', async () => {
    const h = harness();
    const guest = await seedOrder(h, {
      customer_id: null,
      email: 'guest.hash@example.com',
      email_normalized: 'guest.hash@example.com',
      email_hash: 'b'.repeat(64),
      number: 'TEST-GH-1',
      attempt_id: 'att-gh-1',
    });
    await seedOrder(h, {
      customer_id: null,
      email: 'guest.hash@example.com',
      email_normalized: 'guest.hash@example.com',
      email_hash: 'b'.repeat(64),
      state: 'draft',
      number: null,
      placed_at: null,
      attempt_id: 'draft:gh',
    });
    await seedOrder(h, {
      customer_id: null,
      email_hash: 'c'.repeat(64),
      number: 'TEST-GH-2',
      attempt_id: 'att-gh-2',
    });
    const page = (await listByEmailHash(h.sdk, { email_hash: 'b'.repeat(64) })) as {
      items: Array<{ id: string }>;
      next_cursor: string | null;
    };
    assert.deepEqual(
      page.items.map((item) => item.id),
      [guest.id],
    );
    await assert.rejects(listByEmailHash(h.sdk, { email_hash: 'not-a-hash' }), { code: 'bad_input' });
  });
});
