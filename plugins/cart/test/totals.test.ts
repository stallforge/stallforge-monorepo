import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { parseMinor } from '#sdk/money';
import { type AdjustmentInput, totals } from '../src/totals.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const cartDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const deps = ['catalog', 'pricing', 'customers', 'shipping-manual', 'tax-manual'] as const;

async function withCommerce(run: (host: Host) => Promise<void>) {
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

describe('totals table', () => {
  const cases: Array<{
    name: string;
    lines: Array<{ amount: string }>;
    shipping: string;
    tax: string;
    adjustments: AdjustmentInput[];
    expected: {
      subtotal: string;
      shipping_total: string;
      tax_total: string;
      discount_total: string;
      surcharge_total: string;
      total: string;
    };
  }> = [
    {
      name: 'plain sum',
      lines: [{ amount: '1000' }, { amount: '500' }],
      shipping: '200',
      tax: '150',
      adjustments: [],
      expected: {
        subtotal: '1500',
        shipping_total: '200',
        tax_total: '150',
        discount_total: '0',
        surcharge_total: '0',
        total: '1850',
      },
    },
    {
      name: 'discount and surcharge',
      lines: [{ amount: '1000' }],
      shipping: '100',
      tax: '50',
      adjustments: [
        { kind: 'discount', amount: '200' },
        { kind: 'surcharge', amount: '25' },
      ],
      expected: {
        subtotal: '1000',
        shipping_total: '100',
        tax_total: '50',
        discount_total: '200',
        surcharge_total: '25',
        total: '975',
      },
    },
    {
      name: 'total floors at zero',
      lines: [{ amount: '100' }],
      shipping: '0',
      tax: '0',
      adjustments: [{ kind: 'discount', amount: '500' }],
      expected: {
        subtotal: '100',
        shipping_total: '0',
        tax_total: '0',
        discount_total: '500',
        surcharge_total: '0',
        total: '0',
      },
    },
  ];

  for (const row of cases) {
    test(row.name, () => {
      const result = totals({
        lines: row.lines,
        shipping: row.shipping,
        tax: row.tax,
        adjustments: row.adjustments,
      });
      assert.deepEqual(result, row.expected);
      const identity =
        parseMinor(result.subtotal, 'subtotal') +
        parseMinor(result.shipping_total, 'shipping') +
        parseMinor(result.tax_total, 'tax') +
        parseMinor(result.surcharge_total, 'surcharge') -
        parseMinor(result.discount_total, 'discount');
      const floored = identity < 0n ? 0n : identity;
      assert.equal(floored.toString(), result.total);
    });
  }
});

test('property: random carts keep the sum identity and never go below zero', () => {
  for (let i = 0; i < 80; i += 1) {
    const lineCount = 1 + (i % 5);
    const lines = Array.from({ length: lineCount }, (_, index) => ({
      amount: String(100 + ((i * 17 + index * 31) % 9000)),
    }));
    const shipping = String((i * 13) % 500);
    const tax = String((i * 7) % 300);
    const adjustments: AdjustmentInput[] = [];
    if (i % 2 === 0) adjustments.push({ kind: 'discount', amount: String(1 + ((i * 11) % 800)) });
    if (i % 3 === 0) adjustments.push({ kind: 'surcharge', amount: String(1 + ((i * 5) % 200)) });
    if (i % 4 === 0) {
      // Inclusive-style gross lines still feed digit-string amounts into totals.
      lines.push({ amount: String(1100 + (i % 50)) });
    }
    const result = totals({ lines, shipping, tax, adjustments });
    const identity =
      parseMinor(result.subtotal, 'subtotal') +
      parseMinor(result.shipping_total, 'shipping') +
      parseMinor(result.tax_total, 'tax') +
      parseMinor(result.surcharge_total, 'surcharge') -
      parseMinor(result.discount_total, 'discount');
    const floored = identity < 0n ? 0n : identity;
    assert.equal(result.total, floored.toString(), `case ${i}`);
    assert.ok(parseMinor(result.total, 'total') >= 0n);
  }
});

test('set_adjustments replaces one source; snapshot returns them; no adjustment route', async () => {
  await withCommerce(async (host) => {
    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Adj Widget',
        handle: 'adj-widget',
        variants: [{ sku: 'ADJ-1', weight_grams: 100, requires_shipping: false }],
      },
    });
    const variantId = (created.body as { variants: Array<{ id: string }> }).variants[0].id;
    await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: variantId, currency: 'USD', amount: '1000' },
    });
    const made = await host.callRoute('cart', {
      method: 'POST',
      path: '/carts',
      params: {},
      query: {},
      headers: {},
      body: { currency: 'USD', country: 'US' },
    });
    const cartId = (made.body as { id: string }).id;
    await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1 },
    });
    await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/addresses`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: {
        billing_address: {
          first_name: 'Ada',
          last_name: 'Lovelace',
          line1: '1 Main',
          city: 'Sacramento',
          region: 'US-CA',
          postal_code: '95814',
          country: 'US',
        },
      },
    });

    await host.callHandler('cart', 'setAdjustments', {
      cart_id: cartId,
      source: 'promo',
      adjustments: [
        { kind: 'discount', label: 'Welcome', amount: '100' },
        { kind: 'surcharge', label: 'Gift wrap', amount: '50' },
      ],
    });
    await host.callHandler('cart', 'setAdjustments', {
      cart_id: cartId,
      source: 'promo',
      adjustments: [{ kind: 'discount', label: 'Welcome', amount: '200' }],
    });
    await host.callHandler('cart', 'setAdjustments', {
      cart_id: cartId,
      source: 'fees',
      adjustments: [{ kind: 'surcharge', label: 'Handling', amount: '25' }],
    });

    const snap = (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as {
      adjustments: Array<{ kind: string; label: string; amount: string; source: string }>;
      discount_total: string;
      surcharge_total: string;
      total: string;
      subtotal: string;
      shipping: string;
      tax: string;
    };
    assert.equal(snap.adjustments.length, 2);
    assert.ok(snap.adjustments.some((row) => row.source === 'promo' && row.amount === '200'));
    assert.ok(snap.adjustments.some((row) => row.source === 'fees' && row.amount === '25'));
    assert.equal(snap.discount_total, '200');
    assert.equal(snap.surcharge_total, '25');
    const identity =
      BigInt(snap.subtotal) +
      BigInt(snap.shipping) +
      BigInt(snap.tax) +
      BigInt(snap.surcharge_total) -
      BigInt(snap.discount_total);
    const floored = identity < 0n ? 0n : identity;
    assert.equal(snap.total, floored.toString());

    const bad = await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/adjustments`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { adjustments: [] },
    });
    assert.equal((bad.body as { error?: { code?: string } }).error?.code, 'not_found');

    await assert.rejects(
      () =>
        host.callHandler('cart', 'setAdjustments', {
          cart_id: cartId,
          source: 'promo',
          adjustments: [{ kind: 'discount', label: '', amount: '10' }],
        }),
      (error: { code?: string }) => error.code === 'bad_input',
    );
    const afterBad = (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as {
      adjustments: unknown[];
    };
    assert.equal(afterBad.adjustments.length, 2);
  });
});
