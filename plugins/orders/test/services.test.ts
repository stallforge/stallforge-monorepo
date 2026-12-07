import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { getOrderForCustomer, listByCustomer } from '../src/services.ts';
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
