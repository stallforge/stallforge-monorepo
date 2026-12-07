import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { applyTax, type PricedLine, type SlotTaxLine, splitInclusive } from '../src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const cartDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const deps = ['catalog', 'pricing', 'customers', 'shipping-manual', 'tax-manual'] as const;

const usAddress = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  line1: '1 Main St',
  city: 'Sacramento',
  region: 'US-CA',
  postal_code: '95814',
  country: 'US',
};

async function putCartAddresses(host: Host, cartId: string) {
  const answer = await host.callRoute('cart', {
    method: 'PUT',
    path: `/carts/${cartId}/addresses`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: {
      email: 'buyer@example.com',
      shipping_address: usAddress,
      billing_address: usAddress,
    },
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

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

async function seedVariant(
  host: Host,
  sku: string,
  amount: string,
  options: { includes_tax?: boolean; tax_class?: string; currency?: string; requires_shipping?: boolean } = {},
) {
  const currency = options.currency ?? 'USD';
  const taxClass = options.tax_class ?? 'standard';
  const variant: Record<string, string | number | boolean> = { sku, weight_grams: 250, tax_class: taxClass };
  if (options.requires_shipping !== undefined) variant.requires_shipping = options.requires_shipping;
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
      variants: [variant],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body as { variants: Array<{ id: string; sku: string }> };
  const variantId = product.variants[0].id;
  const priced = await host.callRoute('pricing', {
    method: 'PUT',
    path: '/prices',
    params: {},
    query: {},
    headers: {},
    body: {
      variant_id: variantId,
      currency,
      amount,
      includes_tax: options.includes_tax === true,
    },
  });
  assert.ok(priced.status === 200 || priced.status === 201, JSON.stringify(priced.body));
  return variantId;
}

async function seedShipping(host: Host) {
  const zone = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/zones',
    params: {},
    query: {},
    headers: {},
    body: { name: 'United States', countries: ['US'] },
  });
  assert.equal(zone.status, 201, JSON.stringify(zone.body));
  const zoneId = (zone.body as { id: string }).id;
  const option = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/options',
    params: {},
    query: {},
    headers: {},
    body: {
      zone_id: zoneId,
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

test('POST /carts creates a cart; unknown currency is bad_input', async () => {
  await withCommerce(async (host) => {
    const made = await host.callRoute('cart', {
      method: 'POST',
      path: '/carts',
      params: {},
      query: {},
      headers: {},
      body: { currency: 'USD', country: 'US' },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const cart = made.body as { id: string; currency: string; country: string };
    assert.equal(cart.currency, 'USD');
    assert.equal(cart.country, 'US');
    assert.equal(typeof cart.id, 'string');

    const bad = await host.callRoute('cart', {
      method: 'POST',
      path: '/carts',
      params: {},
      query: {},
      headers: {},
      body: { currency: 'ZZZ', country: 'US' },
    });
    assert.equal((bad.body as { error?: { code?: string } }).error?.code, 'bad_input');
  });
});

test('POST /carts/:id/lines merges variants; refuses unit_price and fractional quantity', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'CART-A', '1299');
    const made = await host.callRoute('cart', {
      method: 'POST',
      path: '/carts',
      params: {},
      query: {},
      headers: {},
      body: { currency: 'USD', country: 'US' },
    });
    const cartId = (made.body as { id: string }).id;

    const first = await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1 },
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));

    const second = await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 2 },
    });
    assert.ok(second.status === 200 || second.status === 201, JSON.stringify(second.body));
    assert.equal((second.body as { quantity: number }).quantity, 3);

    const pricedBody = await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1, unit_price: '1' },
    });
    assert.equal((pricedBody.body as { error?: { code?: string } }).error?.code, 'bad_input');

    const fractional = await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1.5 },
    });
    assert.equal((fractional.body as { error?: { code?: string } }).error?.code, 'bad_input');
  });
});

test('PUT shipping and GET cart return lines and option without totals', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'CART-B', '500');
    const optionId = await seedShipping(host);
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
    const shipped = await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { option_id: optionId },
    });
    assert.equal(shipped.status, 200, JSON.stringify(shipped.body));

    const got = await host.callRoute('cart', {
      method: 'GET',
      path: `/carts/${cartId}`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(got.status, 200, JSON.stringify(got.body));
    const body = got.body as {
      lines: Array<{ variant_id: string; quantity: number }>;
      shipping_option_id: string;
      subtotal?: unknown;
      total?: unknown;
    };
    assert.equal(body.lines.length, 1);
    assert.equal(body.lines[0].variant_id, variantId);
    assert.equal(body.shipping_option_id, optionId);
    assert.equal(body.subtotal, undefined);
    assert.equal(body.total, undefined);
  });
});

test('snapshot prices lines, shipping and tax as digit strings; empty cart is bad_input', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'CART-C', '1299');
    const optionId = await seedShipping(host);
    const made = await host.callRoute('cart', {
      method: 'POST',
      path: '/carts',
      params: {},
      query: {},
      headers: {},
      body: { currency: 'USD', country: 'US' },
    });
    const cartId = (made.body as { id: string }).id;

    await assert.rejects(
      () => host.callHandler('cart', 'snapshot', { cart_id: cartId }),
      (error: { code?: string }) => error.code === 'bad_input',
    );

    await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 2 },
    });
    await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { option_id: optionId },
    });
    await putCartAddresses(host, cartId);

    const snap = (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as {
      currency: string;
      subtotal: string;
      shipping: string;
      tax: string;
      total: string;
      ship_to: { country: string };
      lines: Array<{
        variant_id: string;
        title: string;
        sku: string;
        quantity: number;
        unit_price: string;
        line_total: string;
        tax_lines: unknown[];
        tax_class: string;
      }>;
    };

    assert.equal(snap.currency, 'USD');
    assert.equal(snap.ship_to.country, 'US');
    assert.equal(snap.lines.length, 1);
    assert.equal(snap.lines[0].unit_price, '1299');
    assert.equal(snap.lines[0].quantity, 2);
    assert.equal(snap.lines[0].line_total, '2598');
    assert.equal(snap.lines[0].title, 'Widget CART-C');
    assert.equal(snap.lines[0].sku, 'CART-C');
    assert.equal(snap.subtotal, '2598');
    assert.equal(snap.shipping, '500');
    assert.equal(snap.tax, '0');
    assert.equal(snap.total, '3098');
    assert.match(snap.subtotal, /^\d+$/);
    assert.match(snap.shipping, /^\d+$/);
    assert.match(snap.tax, /^\d+$/);
    assert.match(snap.total, /^\d+$/);
    assert.equal(BigInt(snap.subtotal) + BigInt(snap.shipping) + BigInt(snap.tax), BigInt(snap.total));
    assert.equal(snap.lines[0].tax_class, 'standard');
    assert.ok(Array.isArray(snap.lines[0].tax_lines));
    assert.equal((snap.lines[0].tax_lines[0] as { rounding?: string | null }).rounding, 'half_up');
  });
});

const priced = (
  id: string,
  unit: string,
  quantity: number,
  includesTax: boolean,
  cls: string | null = null,
): PricedLine => ({
  line_id: id,
  unit_price: unit,
  quantity,
  includes_tax: includesTax,
  tax_class: cls,
});

const slot = (id: string, bps: number, tax: string, extra: Partial<SlotTaxLine> = {}): SlotTaxLine => ({
  line_id: id,
  tax,
  rate_bps: bps,
  name: 'GST',
  jurisdiction: 'IN',
  rounding: 'half_up',
  ...extra,
});

describe('inclusive prices', () => {
  test('an inclusive 1000 line at 1000 basis points has net 909, tax 91 and a cart total of 1000', () => {
    assert.deepEqual(splitInclusive(1000n, 1000), { net: 909n, tax: 91n });
    const cart = applyTax([priced('a', '1000', 1, true)], [slot('a', 1000, '100')], null);
    assert.equal(cart.lines[0]?.net, '909');
    assert.equal(cart.lines[0]?.tax, '91');
    assert.equal(cart.lines[0]?.line_total, '1000');
    assert.equal(cart.total, '1000');
    assert.equal(cart.subtotal, '909');
    assert.equal(cart.tax_total, '91');
  });

  test('the tax of an inclusive line is rounded, and net is gross minus tax', () => {
    assert.deepEqual(splitInclusive(1005n, 1000), { net: 914n, tax: 91n });
    assert.deepEqual(splitInclusive(55n, 1000), { net: 50n, tax: 5n });
    assert.deepEqual(splitInclusive(11n, 5000), { net: 7n, tax: 4n });
    assert.deepEqual(splitInclusive(1000n, 0), { net: 1000n, tax: 0n });
  });

  test('a mixed cart adds up: subtotal plus shipping plus tax equals the sum of the line totals plus shipping and its tax', () => {
    const cart = applyTax(
      [priced('x', '1000', 2, false), priced('i', '1000', 1, true)],
      [slot('x', 800, '160'), slot('i', 1000, '100')],
      { amount: '500', tax: '40' },
    );
    assert.equal(cart.subtotal, '2909');
    assert.equal(cart.tax_total, String(160 + 91 + 40));
    assert.equal(cart.total, String(2909 + 500 + 291));
    const lineTotals = cart.lines.reduce((sum, line) => sum + BigInt(line.line_total), 0n);
    assert.equal(BigInt(cart.total), lineTotals + BigInt(cart.shipping) + BigInt(cart.shipping_tax));
  });

  test('an exclusive line keeps the provider result whole and invents no rounding mode', () => {
    const cart = applyTax(
      [priced('x', '1000', 1, false, 'reduced')],
      [{ line_id: 'x', tax: '50', rate_bps: 500, name: 'Reduced', jurisdiction: null }],
      null,
    );
    assert.deepEqual(cart.lines[0]?.tax_lines, [
      { jurisdiction: null, rate_bps: 500, tax: '50', rounding: null, name: 'Reduced' },
    ]);
    assert.equal(cart.lines[0]?.tax_class, 'reduced');
  });

  test('an inclusive line records the rate the provider named and the half-up rounding the cart used', () => {
    const cart = applyTax([priced('i', '1000', 1, true)], [slot('i', 1000, '100', { rounding: 'half_even' })], null);
    assert.deepEqual(cart.lines[0]?.tax_lines, [
      { jurisdiction: 'IN', rate_bps: 1000, tax: '91', rounding: 'half_up', name: 'GST' },
    ]);
  });

  test('a missing or extra tax result is an internal error', () => {
    const lines = [priced('a', '100', 1, false), priced('b', '100', 1, false)];
    assert.throws(
      () => applyTax(lines, [slot('a', 0, '0')], null),
      (error: unknown) =>
        typeof error === 'object' && error !== null && (error as { code?: string }).code === 'internal_error',
    );
    assert.throws(
      () => applyTax(lines, [slot('a', 0, '0'), slot('b', 0, '0'), slot('c', 0, '0')], null),
      (error: unknown) =>
        typeof error === 'object' && error !== null && (error as { code?: string }).code === 'internal_error',
    );
  });
});

describe('inclusive golden vectors', () => {
  test('plain keep_gross half-up vectors reproduce tax per line and the grand total', () => {
    const raw: unknown = JSON.parse(
      fs.readFileSync(new URL('../../../packages/contracts/vectors/money-vectors.json', import.meta.url), 'utf8'),
    );
    assert.ok(Array.isArray(raw));
    type Vector = {
      id: string;
      inclusive_policy: string | null;
      rounding_mode: string;
      order_discount_fixed_minor: string | null;
      lines: Array<{
        id: string;
        unit_price_minor: string;
        qty: number;
        rate_bp: number;
        discount_pct_bp: number | null;
        free_shipping: boolean;
      }>;
      expected: {
        lines: Record<string, { tax: string; total: string }>;
        order: { grand_total: string; tax_total: string };
      };
    };
    const eligible = (raw as Vector[]).filter(
      (vector) =>
        vector.inclusive_policy === 'keep_gross' &&
        vector.rounding_mode === 'half_up' &&
        vector.order_discount_fixed_minor === null &&
        vector.lines.every((line) => line.discount_pct_bp === null && !line.free_shipping),
    );
    assert.ok(eligible.length > 0);
    let inclusiveLines = 0;
    for (const vector of eligible) {
      const lines = vector.lines.map((line) => priced(line.id, line.unit_price_minor, line.qty, true));
      const results = vector.lines.map((line) => slot(line.id, line.rate_bp, '0'));
      const cart = applyTax(lines, results, null);
      inclusiveLines += cart.lines.length;
      for (const line of cart.lines) {
        assert.equal(line.tax, vector.expected.lines[line.line_id]?.tax, `${vector.id} ${line.line_id}`);
        assert.equal(line.line_total, vector.expected.lines[line.line_id]?.total, `${vector.id} ${line.line_id}`);
      }
      assert.equal(cart.total, vector.expected.order.grand_total, vector.id);
      assert.equal(cart.tax_total, vector.expected.order.tax_total, vector.id);
    }
    assert.equal(inclusiveLines, 20);
  });
});

test('a mixed inclusive and exclusive cart snapshot totals the parts', async () => {
  await withCommerce(async (host) => {
    await host.callRoute('tax-manual', {
      method: 'PUT',
      path: '/rates',
      params: {},
      query: {},
      headers: {},
      body: {
        country: 'US',
        tax_class: 'standard',
        rate_bps: 1000,
        name: 'US 10',
        jurisdiction: 'US',
      },
    });
    const exclusiveId = await seedVariant(host, 'MIX-EX', '1000', { includes_tax: false });
    const inclusiveId = await seedVariant(host, 'MIX-IN', '1000', { includes_tax: true });
    const optionId = await seedShipping(host);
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
      body: { variant_id: exclusiveId, quantity: 1 },
    });
    await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: inclusiveId, quantity: 1 },
    });
    await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { option_id: optionId },
    });
    await putCartAddresses(host, cartId);

    const snap = (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as {
      subtotal: string;
      shipping: string;
      tax: string;
      shipping_tax: string;
      total: string;
      lines: Array<{
        includes_tax: boolean;
        line_total: string;
        tax: string;
        net: string;
        tax_lines: Array<{ rate_bps: number; tax: string; rounding: string | null }>;
      }>;
    };

    const exclusive = snap.lines.find((line) => line.includes_tax === false);
    const inclusive = snap.lines.find((line) => line.includes_tax === true);
    assert.ok(exclusive);
    assert.ok(inclusive);
    assert.equal(exclusive.net, '1000');
    assert.equal(exclusive.tax, '100');
    assert.equal(exclusive.line_total, '1100');
    assert.equal(inclusive.net, '909');
    assert.equal(inclusive.tax, '91');
    assert.equal(inclusive.line_total, '1000');
    assert.equal(snap.subtotal, '1909');
    assert.equal(snap.shipping, '500');
    assert.equal(snap.shipping_tax, '50');
    assert.equal(snap.tax, '241');
    assert.equal(snap.total, '2650');
    assert.equal(BigInt(snap.subtotal) + BigInt(snap.shipping) + BigInt(snap.tax), BigInt(snap.total));
  });
});

test('subtotal returns priced lines only; unknown cart is not_found', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'SUB-A', '1000');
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
      body: { variant_id: variantId, quantity: 3 },
    });

    const money = (await host.callHandler('cart', 'subtotal', { cart_id: cartId })) as {
      subtotal: string;
      currency: string;
    };
    assert.equal(money.currency, 'USD');
    assert.equal(money.subtotal, '3000');

    await assert.rejects(
      () => host.callHandler('cart', 'subtotal', { cart_id: 'missing-cart' }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('selecting a shipping option outside the destination is bad_input; a stale option is not_found at snapshot', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'STALE-A', '1000');
    const usZone = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/zones',
      params: {},
      query: {},
      headers: {},
      body: { name: 'US', countries: ['US'] },
    });
    const deZone = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/zones',
      params: {},
      query: {},
      headers: {},
      body: { name: 'DE', countries: ['DE'] },
    });
    const usOption = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/options',
      params: {},
      query: {},
      headers: {},
      body: {
        zone_id: (usZone.body as { id: string }).id,
        type: 'flat',
        label: 'US',
        amount: '500',
        currency: 'USD',
      },
    });
    const deOption = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/options',
      params: {},
      query: {},
      headers: {},
      body: {
        zone_id: (deZone.body as { id: string }).id,
        type: 'flat',
        label: 'DE',
        amount: '700',
        currency: 'EUR',
      },
    });
    const usOptionId = (usOption.body as { id: string }).id;
    const deOptionId = (deOption.body as { id: string }).id;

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

    const refused = await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { option_id: deOptionId },
    });
    assert.equal((refused.body as { error?: { code?: string } }).error?.code, 'bad_input');

    await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { option_id: usOptionId },
    });
    await putCartAddresses(host, cartId);
    await host.callRoute('shipping-manual', {
      method: 'DELETE',
      path: `/options/${usOptionId}`,
      params: { id: usOptionId },
      query: {},
      headers: {},
      body: null,
    });
    await assert.rejects(
      () => host.callHandler('cart', 'snapshot', { cart_id: cartId }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('store cart routes return the snapshot view and require the cart token', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'STORE-CART', '1500');
    const optionId = await seedShipping(host);

    const created = await host.callRoute('cart', {
      method: 'POST',
      path: '/store/carts',
      params: {},
      query: {},
      headers: {},
      body: { currency: 'USD', country: 'US' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const token = created.headers?.['x-cart-token'];
    assert.equal(typeof token, 'string');
    assert.ok(token && token.length > 10);
    const cart = created.body as Record<string, unknown>;
    assert.equal(typeof cart.id, 'string');
    assert.deepEqual(Object.keys(cart).sort(), [
      'adjustments',
      'billing_address',
      'currency',
      'discount_total',
      'email',
      'id',
      'lines',
      'shipping',
      'shipping_address',
      'shipping_option_id',
      'subtotal',
      'tax',
      'total',
    ]);
    assert.equal(cart.token_hash, undefined);
    assert.equal(cart.customer_id, undefined);
    const cartId = String(cart.id);

    const denied = await host.callRoute('cart', {
      method: 'GET',
      path: `/store/carts/${cartId}`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(denied.status, 403);

    const lined = await host.callRoute('cart', {
      method: 'PUT',
      path: `/store/carts/${cartId}/lines/${variantId}`,
      params: { id: cartId, variant_id: variantId },
      query: {},
      headers: { 'x-cart-token': token as string },
      body: { quantity: 2 },
    });
    assert.equal(lined.status, 200, JSON.stringify(lined.body));
    const afterLine = lined.body as {
      lines: Array<Record<string, unknown>>;
      subtotal: string;
      token_hash?: string;
    };
    assert.equal(afterLine.lines.length, 1);
    assert.deepEqual(Object.keys(afterLine.lines[0]).sort(), [
      'line_id',
      'line_total',
      'quantity',
      'sku',
      'title',
      'unit_price',
      'variant_id',
    ]);
    assert.equal(afterLine.token_hash, undefined);
    assert.equal(afterLine.subtotal, '3000');

    await host.callRoute('cart', {
      method: 'PUT',
      path: `/store/carts/${cartId}/addresses`,
      params: { id: cartId },
      query: {},
      headers: { 'x-cart-token': token as string },
      body: {
        email: 'buyer@example.com',
        shipping_address: usAddress,
        billing_address: usAddress,
      },
    });
    const options = await host.callRoute('cart', {
      method: 'GET',
      path: `/store/carts/${cartId}/shipping-options`,
      params: { id: cartId },
      query: {},
      headers: { 'x-cart-token': token as string },
      body: null,
    });
    assert.equal(options.status, 200, JSON.stringify(options.body));
    const optionList = (options.body as { options: Array<{ rate_id: string }> }).options;
    assert.ok(optionList.some((entry) => entry.rate_id === optionId));

    const shipped = await host.callRoute('cart', {
      method: 'PUT',
      path: `/store/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: { 'x-cart-token': token as string },
      body: { option_id: optionId },
    });
    assert.equal(shipped.status, 200, JSON.stringify(shipped.body));
    const view = shipped.body as {
      shipping_option_id: string;
      shipping: string;
      tax: string;
      total: string;
      email: string;
    };
    assert.equal(view.shipping_option_id, optionId);
    assert.equal(view.email, 'buyer@example.com');
    assert.equal(view.shipping, '500');
    assert.ok(typeof view.tax === 'string');
    assert.ok(typeof view.total === 'string');
  });
});

type DiscountSnap = {
  subtotal: string;
  shipping: string;
  tax: string;
  shipping_tax: string;
  total: string;
  discount_total: string;
  discount_code: string | null;
  adjustments: Array<{ kind: string; label: string; amount: string; source: string }>;
  lines: Array<{ net: string; tax: string; line_total: string }>;
};

async function putUsRate(host: Host) {
  const answer = await host.callRoute('tax-manual', {
    method: 'PUT',
    path: '/rates',
    params: {},
    query: {},
    headers: {},
    body: { country: 'US', tax_class: 'standard', rate_bps: 1000, name: 'US 10', jurisdiction: 'US' },
  });
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
}

async function cartWithLine(host: Host, variantId: string, quantity: number) {
  const made = await host.callRoute('cart', {
    method: 'POST',
    path: '/carts',
    params: {},
    query: {},
    headers: {},
    body: { currency: 'USD', country: 'US' },
  });
  const cartId = (made.body as { id: string }).id;
  const added = await host.callRoute('cart', {
    method: 'POST',
    path: `/carts/${cartId}/lines`,
    params: { id: cartId },
    query: {},
    headers: {},
    body: { variant_id: variantId, quantity },
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  await putCartAddresses(host, cartId);
  return cartId;
}

async function setRule(host: Host, cartId: string, rule: Record<string, unknown>, code?: string) {
  const adjustment: Record<string, unknown> = { kind: 'discount', label: 'Ten off', rule };
  if (code !== undefined) adjustment.code = code;
  await host.callHandler('cart', 'setAdjustments', {
    cart_id: cartId,
    source: 'promotion',
    adjustments: [adjustment],
  } as never);
}

async function snapOf(host: Host, cartId: string): Promise<DiscountSnap> {
  return (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as DiscountSnap;
}

describe('rule-based discounts reduce the taxable base', () => {
  test('a percentage rule lowers tax on an exclusive line', async () => {
    await withCommerce(async (host) => {
      await putUsRate(host);
      const variantId = await seedVariant(host, 'DSC-EX', '10000', { requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 1);
      await setRule(host, cartId, { type: 'percentage', bps: 1000 });
      const snap = await snapOf(host, cartId);
      assert.equal(snap.tax, '900');
      assert.equal(snap.subtotal, '10000');
      assert.equal(snap.discount_total, '1000');
      assert.equal(snap.total, '9900');
    });
  });

  test('a percentage rule lowers tax on an inclusive line', async () => {
    await withCommerce(async (host) => {
      await putUsRate(host);
      const variantId = await seedVariant(host, 'DSC-IN', '1000', { includes_tax: true, requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 1);
      await setRule(host, cartId, { type: 'percentage', bps: 1000 });
      const snap = await snapOf(host, cartId);
      assert.equal(snap.tax, '82');
      assert.equal(snap.lines[0]?.net, '918');
      assert.equal(snap.discount_total, '100');
      assert.equal(snap.total, '900');
    });
  });

  test('a full discount sends a zero amount to the tax slot', async () => {
    await withCommerce(async (host) => {
      await putUsRate(host);
      const variantId = await seedVariant(host, 'DSC-FULL', '2500', { requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 2);
      await setRule(host, cartId, { type: 'percentage', bps: 10000 });
      const snap = await snapOf(host, cartId);
      assert.equal(snap.tax, '0');
      assert.equal(snap.discount_total, '5000');
      assert.equal(snap.total, '0');
    });
  });

  test('a free shipping rule removes the shipping cost and leaves item prices alone', async () => {
    await withCommerce(async (host) => {
      const variantId = await seedVariant(host, 'DSC-SHIP', '1000');
      const optionId = await seedShipping(host);
      const cartId = await cartWithLine(host, variantId, 1);
      const shipped = await host.callRoute('cart', {
        method: 'PUT',
        path: `/carts/${cartId}/shipping`,
        params: { id: cartId },
        query: {},
        headers: {},
        body: { option_id: optionId },
      });
      assert.equal(shipped.status, 200, JSON.stringify(shipped.body));
      const before = await snapOf(host, cartId);
      assert.equal(before.shipping, '500');
      await setRule(host, cartId, { type: 'free_shipping' });
      const after = await snapOf(host, cartId);
      assert.equal(after.discount_total, before.shipping);
      assert.equal(after.subtotal, before.subtotal);
      assert.equal(after.shipping_tax, '0');
      assert.equal(BigInt(after.total), BigInt(before.total) - BigInt(before.shipping) - BigInt(before.shipping_tax));
    });
  });

  test('the discount follows a quantity change', async () => {
    await withCommerce(async (host) => {
      const variantId = await seedVariant(host, 'DSC-QTY', '1000', { requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 1);
      await setRule(host, cartId, { type: 'percentage', bps: 1000 });
      assert.equal((await snapOf(host, cartId)).discount_total, '100');
      const put = await host.callRoute('cart', {
        method: 'PUT',
        path: `/carts/${cartId}/lines/${variantId}`,
        params: { id: cartId, variant_id: variantId },
        query: {},
        headers: {},
        body: { quantity: 3 },
      });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      const snap = await snapOf(host, cartId);
      assert.equal(snap.subtotal, '3000');
      assert.equal(snap.discount_total, '300');
    });
  });

  test('a rule below its minimum subtotal gives no discount', async () => {
    await withCommerce(async (host) => {
      const variantId = await seedVariant(host, 'DSC-MIN', '1000', { requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 1);
      await setRule(host, cartId, { type: 'percentage', bps: 1000, min_subtotal: '5000' }, 'BIGSPEND');
      const snap = await snapOf(host, cartId);
      assert.equal(snap.discount_total, '0');
      assert.equal(snap.discount_code, null);
      assert.equal(snap.total, '1000');
      assert.deepEqual(snap.adjustments, []);
    });
  });

  test('a legacy amount-only discount still applies after tax', async () => {
    await withCommerce(async (host) => {
      await putUsRate(host);
      const variantId = await seedVariant(host, 'DSC-LEG', '10000', { requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 1);
      await host.callHandler('cart', 'setAdjustments', {
        cart_id: cartId,
        source: 'manual',
        adjustments: [{ kind: 'discount', label: 'Goodwill', amount: '1000' }],
      } as never);
      const snap = await snapOf(host, cartId);
      assert.equal(snap.tax, '1000');
      assert.equal(snap.discount_total, '1000');
      assert.equal(snap.total, '10000');
      assert.equal(snap.discount_code, null);
    });
  });

  test('the snapshot carries the discount code and total for orders', async () => {
    await withCommerce(async (host) => {
      const variantId = await seedVariant(host, 'DSC-CODE', '2000', { requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 1);
      await setRule(host, cartId, { type: 'percentage', bps: 1000 }, 'SAVE10');
      const withCode = await snapOf(host, cartId);
      assert.equal(withCode.discount_code, 'SAVE10');
      assert.equal(withCode.discount_total, '200');
      await host.callHandler('cart', 'setAdjustments', {
        cart_id: cartId,
        source: 'promotion',
        adjustments: [],
      } as never);
      const cleared = await snapOf(host, cartId);
      assert.equal(cleared.discount_code, null);
      assert.equal(cleared.discount_total, '0');
    });
  });

  test('set_adjustments rejects a rule on a surcharge, a code without a rule and a bad rule', async () => {
    await withCommerce(async (host) => {
      const variantId = await seedVariant(host, 'DSC-BAD', '1000', { requires_shipping: false });
      const cartId = await cartWithLine(host, variantId, 1);
      const cases: Array<Record<string, unknown>> = [
        { kind: 'surcharge', label: 'x', rule: { type: 'percentage', bps: 100 } },
        { kind: 'discount', label: 'x', amount: '100', code: 'SAVE10' },
        { kind: 'discount', label: 'x', rule: { type: 'percentage', bps: 0 } },
        { kind: 'discount', label: 'x', rule: { type: 'percentage', bps: 100 }, code: 'x'.repeat(51) },
        { kind: 'discount', label: 'x' },
      ];
      for (const adjustment of cases) {
        await assert.rejects(
          () =>
            host.callHandler('cart', 'setAdjustments', {
              cart_id: cartId,
              source: 'promotion',
              adjustments: [adjustment],
            } as never),
          (error: { code?: string }) => error.code === 'bad_input',
          JSON.stringify(adjustment),
        );
      }
    });
  });
});
