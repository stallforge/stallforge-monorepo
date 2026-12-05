import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const here = path.dirname(fileURLToPath(import.meta.url));
const cartDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const deps = ['catalog', 'pricing', 'shipping-manual', 'tax-manual'] as const;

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

async function seedVariant(host: Host, sku: string, amount: string) {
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
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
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
    body: { variant_id: variantId, currency: 'USD', amount },
  });
  assert.ok(priced.status === 200 || priced.status === 201, JSON.stringify(priced.body));
  return variantId;
}

async function seedShipping(host: Host) {
  const option = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/options',
    params: {},
    query: {},
    headers: {},
    body: {
      label: 'US Flat',
      amount: '500',
      currency: 'USD',
      estimated_days: 3,
      countries: ['US'],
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
  });
});
