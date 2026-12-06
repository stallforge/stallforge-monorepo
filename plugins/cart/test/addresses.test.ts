import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { type StoredAddress, taxDestination } from '../src/addresses.ts';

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
  options: { requires_shipping?: boolean; weight_grams?: number; currency?: string } = {},
) {
  const currency = options.currency ?? 'USD';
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
      variants: [
        {
          sku,
          weight_grams: options.weight_grams ?? 250,
          tax_class: 'standard',
          requires_shipping: options.requires_shipping !== false,
        },
      ],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body as { variants: Array<{ id: string }> };
  const variantId = product.variants[0].id;
  const priced = await host.callRoute('pricing', {
    method: 'PUT',
    path: '/prices',
    params: {},
    query: {},
    headers: {},
    body: { variant_id: variantId, currency, amount },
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

async function makeCart(host: Host) {
  const made = await host.callRoute('cart', {
    method: 'POST',
    path: '/carts',
    params: {},
    query: {},
    headers: {},
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return (made.body as { id: string }).id;
}

test('taxDestination picks shipping when needed and billing otherwise', () => {
  const shipping: StoredAddress = {
    first_name: 'Ada',
    last_name: 'Lovelace',
    company: null,
    line1: '1 Main',
    line2: null,
    city: 'Sacramento',
    region: 'US-CA',
    postal_code: '95814',
    country: 'US',
    phone: null,
    formatted: 'ship',
  };
  const billing: StoredAddress = {
    first_name: 'Ada',
    last_name: 'Lovelace',
    company: null,
    line1: '2 Side',
    line2: null,
    city: 'Berlin',
    region: 'DE-BE',
    postal_code: '10115',
    country: 'DE',
    phone: null,
    formatted: 'bill',
  };
  assert.deepEqual(taxDestination(true, shipping, billing), {
    country: 'US',
    region: 'US-CA',
    postal_code: '95814',
  });
  assert.deepEqual(taxDestination(false, shipping, billing), {
    country: 'DE',
    region: 'DE-BE',
    postal_code: '10115',
  });
  assert.throws(
    () => taxDestination(true, null, billing),
    (error: { code?: string; message?: string }) =>
      error.code === 'bad_input' && String(error.message).includes('shipping_address'),
  );
  assert.throws(
    () => taxDestination(false, shipping, null),
    (error: { code?: string; message?: string }) =>
      error.code === 'bad_input' && String(error.message).includes('billing_address'),
  );
});

test('digital-only cart snapshots with no shipping address and shipping 0', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'DIG-1', '1500', { requires_shipping: false });
    const cartId = await makeCart(host);
    await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1 },
    });
    const addressed = await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/addresses`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: {
        email: ' Ada@Example.COM ',
        billing_address: usAddress,
      },
    });
    assert.equal(addressed.status, 200, JSON.stringify(addressed.body));
    assert.equal((addressed.body as { email: string }).email, 'ada@example.com');

    const snap = (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as {
      shipping: string;
      requires_shipping: boolean;
      shipping_option_id: string | null;
      ship_to: { country: string; postal_code?: string };
      total: string;
    };
    assert.equal(snap.requires_shipping, false);
    assert.equal(snap.shipping, '0');
    assert.equal(snap.shipping_option_id, null);
    assert.equal(snap.ship_to.country, 'US');
    assert.equal(snap.ship_to.postal_code, '95814');
    assert.match(snap.total, /^\d+$/);
  });
});

test('physical cart without a shipping address is bad_input', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'PHY-1', '1000', { requires_shipping: true });
    const optionId = await seedShipping(host);
    const cartId = await makeCart(host);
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
      path: `/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { option_id: optionId },
    });
    await assert.rejects(
      () => host.callHandler('cart', 'snapshot', { cart_id: cartId }),
      (error: { code?: string; message?: string }) =>
        error.code === 'bad_input' && String(error.message).includes('shipping_address'),
    );
  });
});

test('address validation failure leaves the stored cart unchanged', async () => {
  await withCommerce(async (host) => {
    const cartId = await makeCart(host);
    const ok = await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/addresses`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { email: 'guest@example.com', billing_address: usAddress },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));

    const bad = await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/addresses`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: {
        email: 'other@example.com',
        shipping_address: { ...usAddress, country: 'ZZ' },
      },
    });
    assert.equal((bad.body as { error?: { code?: string } }).error?.code, 'bad_input');

    const got = await host.callRoute('cart', {
      method: 'GET',
      path: `/carts/${cartId}`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: null,
    });
    const body = got.body as {
      email: string;
      billing_address: { country: string; formatted: string } | null;
      shipping_address: unknown;
    };
    assert.equal(body.email, 'guest@example.com');
    assert.equal(body.billing_address?.country, 'US');
    assert.ok(body.billing_address?.formatted);
    assert.equal(body.shipping_address, null);
  });
});

test('below-minimum quantity is refused at line add with the variant named', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'QTY-1', '900');
    const rule = await host.callRoute('pricing', {
      method: 'PUT',
      path: `/quantity-rules/${variantId}`,
      params: { variant_id: variantId },
      query: {},
      headers: {},
      body: { min: 5, max: 20, increment: 5 },
    });
    assert.ok(rule.status === 200 || rule.status === 201, JSON.stringify(rule.body));
    const cartId = await makeCart(host);
    const answer = await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1 },
    });
    const error = (answer.body as { error?: { code?: string; message?: string } }).error;
    assert.equal(error?.code, 'bad_input');
    assert.match(String(error?.message), new RegExp(variantId));
  });
});

test('PUT and DELETE lines set and remove quantities through pricing', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'LINE-1', '400');
    const cartId = await makeCart(host);
    await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 2 },
    });
    const updated = await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/lines/${variantId}`,
      params: { id: cartId, variant_id: variantId },
      query: {},
      headers: {},
      body: { quantity: 4 },
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal((updated.body as { quantity: number }).quantity, 4);

    const removed = await host.callRoute('cart', {
      method: 'DELETE',
      path: `/carts/${cartId}/lines/${variantId}`,
      params: { id: cartId, variant_id: variantId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));

    const got = await host.callRoute('cart', {
      method: 'GET',
      path: `/carts/${cartId}`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((got.body as { lines: unknown[] }).lines.length, 0);
  });
});

test('physical cart with addresses and option snapshots and names a missing option', async () => {
  await withCommerce(async (host) => {
    const variantId = await seedVariant(host, 'PHY-2', '1000', {
      requires_shipping: true,
      weight_grams: 400,
    });
    const optionId = await seedShipping(host);
    const cartId = await makeCart(host);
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
    await assert.rejects(
      () => host.callHandler('cart', 'snapshot', { cart_id: cartId }),
      (error: { code?: string; message?: string }) =>
        error.code === 'bad_input' && String(error.message).includes('shipping option'),
    );
    await host.callRoute('cart', {
      method: 'PUT',
      path: `/carts/${cartId}/shipping`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { option_id: optionId },
    });
    const snap = (await host.callHandler('cart', 'snapshot', { cart_id: cartId })) as {
      requires_shipping: boolean;
      shipping: string;
      ship_to: { country: string; region?: string; postal_code?: string };
    };
    assert.equal(snap.requires_shipping, true);
    assert.equal(snap.shipping, '500');
    assert.equal(snap.ship_to.country, 'US');
    assert.equal(snap.ship_to.region, 'US-CA');
    assert.equal(snap.ship_to.postal_code, '95814');
  });
});
