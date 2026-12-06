import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { runSlotSuite } from '#sdk/slot-suites';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const call = (host: Host, handler: string, input: Record<string, unknown>) =>
  host.callHandler('shipping-manual', handler, input);

const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
) =>
  host.callRoute('shipping-manual', {
    method,
    path: pathName,
    params,
    query: {},
    headers: {},
    body,
  });

async function putZone(host: Host, body: { name: string; countries: string[]; regions?: string[]; active?: boolean }) {
  const answer = await route(host, 'PUT', '/zones', body);
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
  return answer.body as { id: string; name: string; countries: string[]; regions: string[] };
}

async function putOption(
  host: Host,
  body: {
    zone_id: string;
    type: 'flat' | 'free_over' | 'pickup';
    label: string;
    amount?: string;
    currency: string;
    estimated_days?: number | null;
    tax_class?: string;
    threshold?: string;
    location_id?: string;
    sort?: number;
    active?: boolean;
  },
) {
  const answer = await route(host, 'PUT', '/options', body);
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
  return answer.body as { id: string; label: string; zone_id: string; type: string };
}

test('listRates returns the winning zone options; unmatched returns empty rates', async () => {
  await withHost(async (host) => {
    const us = await putZone(host, { name: 'United States', countries: ['US', 'PR'] });
    const eu = await putZone(host, { name: 'EU', countries: ['DE', 'FR'] });
    await putOption(host, {
      zone_id: us.id,
      type: 'flat',
      label: 'US Ground',
      amount: '500',
      currency: 'USD',
      estimated_days: 5,
      sort: 0,
    });
    await putOption(host, {
      zone_id: eu.id,
      type: 'flat',
      label: 'EU Parcel',
      amount: '1200',
      currency: 'EUR',
      estimated_days: 7,
    });

    const usRates = (await call(host, 'listRates', {
      order_id: 'o1',
      destination: { country: 'US' },
      parcels: [{ weight_grams: 500 }],
    })) as {
      rates: Array<{ rate_id: string; label: string; amount: string; currency: string; estimated_days: number | null }>;
    };
    assert.equal(usRates.rates.length, 1);
    assert.equal(usRates.rates[0].label, 'US Ground');
    assert.equal(usRates.rates[0].amount, '500');
    assert.equal(usRates.rates[0].currency, 'USD');
    assert.equal(usRates.rates[0].estimated_days, 5);
    assert.equal(typeof usRates.rates[0].rate_id, 'string');
    assert.ok(usRates.rates[0].rate_id.length > 0);

    const none = (await call(host, 'listRates', {
      order_id: 'o2',
      destination: { country: 'JP' },
      parcels: [{ weight_grams: 500 }],
    })) as { rates: unknown[] };
    assert.deepEqual(none.rates, []);
  });
});

test('region specificity wins; free_over keeps its amount when no cart money is wired', async () => {
  await withHost(async (host) => {
    const country = await putZone(host, { name: 'US', countries: ['US'] });
    const west = await putZone(host, { name: 'US West', countries: ['US'], regions: ['CA', 'OR'] });
    await putOption(host, {
      zone_id: country.id,
      type: 'flat',
      label: 'Nationwide',
      amount: '800',
      currency: 'USD',
      sort: 0,
    });
    await putOption(host, {
      zone_id: west.id,
      type: 'free_over',
      label: 'West Free Over',
      amount: '600',
      currency: 'USD',
      threshold: '5000',
      sort: 0,
    });
    await putOption(host, {
      zone_id: west.id,
      type: 'pickup',
      label: 'Store pickup',
      currency: 'USD',
      location_id: 'main',
      sort: 1,
    });

    const rates = (await call(host, 'listRates', {
      order_id: 'cart-1',
      destination: { country: 'US', region: 'CA' },
      parcels: [{ weight_grams: 500 }],
    })) as { rates: Array<{ label: string; amount: string }> };
    assert.equal(rates.rates.length, 2);
    assert.equal(rates.rates[0].label, 'West Free Over');
    assert.equal(rates.rates[0].amount, '600');
    assert.equal(rates.rates[1].label, 'Store pickup');
    assert.equal(rates.rates[1].amount, '0');
  });
});

test('invalid country codes, negative amounts and misplaced thresholds are bad_input', async () => {
  await withHost(async (host) => {
    const badZone = await route(host, 'PUT', '/zones', { name: 'Bad', countries: ['USA'] });
    assert.equal((badZone.body as { error?: { code?: string } }).error?.code, 'bad_input');

    const zone = await putZone(host, { name: 'US', countries: ['US'] });
    const negative = await route(host, 'PUT', '/options', {
      zone_id: zone.id,
      type: 'flat',
      label: 'Neg',
      amount: '-1',
      currency: 'USD',
    });
    assert.equal((negative.body as { error?: { code?: string } }).error?.code, 'bad_input');

    const threshold = await route(host, 'PUT', '/options', {
      zone_id: zone.id,
      type: 'flat',
      label: 'Flat',
      amount: '100',
      currency: 'USD',
      threshold: '5000',
    });
    assert.equal((threshold.body as { error?: { code?: string } }).error?.code, 'bad_input');
  });
});

test('deleting a zone deletes its options in one batch', async () => {
  await withHost(async (host) => {
    const zone = await putZone(host, { name: 'US', countries: ['US'] });
    await putOption(host, {
      zone_id: zone.id,
      type: 'flat',
      label: 'A',
      amount: '100',
      currency: 'USD',
    });
    await putOption(host, {
      zone_id: zone.id,
      type: 'flat',
      label: 'B',
      amount: '200',
      currency: 'USD',
    });
    const deleted = await route(host, 'DELETE', `/zones/${zone.id}`, null, { id: zone.id });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const options = await route(host, 'GET', '/options');
    assert.equal(options.status, 200);
    assert.deepEqual((options.body as { items: unknown[] }).items, []);
    const zones = await route(host, 'GET', '/zones');
    assert.deepEqual((zones.body as { items: unknown[] }).items, []);
  });
});

test('createShipment, getTracking and cancelShipment round-trip through the shipments table', async () => {
  await withHost(async (host) => {
    const made = (await call(host, 'createShipment', {
      order_id: 'o1',
      destination: { country: 'US' },
      items: [{ sku: 'A', quantity: 1 }],
    })) as {
      shipment_id: string;
      status: string;
      tracking_number: string | null;
      label_url: string | null;
    };
    assert.equal(typeof made.shipment_id, 'string');
    assert.ok(made.shipment_id.length > 0);
    assert.equal(made.status, 'created');
    assert.equal(made.tracking_number, null);
    assert.equal(made.label_url, null);

    const tracking = (await call(host, 'getTracking', { shipment_id: made.shipment_id })) as {
      status: string;
      events: Array<{ at: string; status: string; note: string | null }>;
    };
    assert.equal(tracking.status, 'created');
    assert.ok(Array.isArray(tracking.events));
    assert.ok(tracking.events.length >= 1);
    assert.equal(tracking.events[0].status, 'created');

    const canceled = (await call(host, 'cancelShipment', { shipment_id: made.shipment_id })) as {
      status: string;
    };
    assert.equal(canceled.status, 'canceled');

    await assert.rejects(
      () => call(host, 'getTracking', { shipment_id: 'nope' }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('the fulfillment slot suite passes against this plugin', async () => {
  const report = await runSlotSuite('fulfillment', dir, { allowRelative: true });
  const failed = report.results.filter((item) => item.status !== 'pass');
  assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  assert.equal(report.ok, true);
  assert.ok(report.results.length > 0);
});

const pluginsRoot = path.resolve(dir, '..');
const commerceDeps = ['catalog', 'pricing', 'tax-manual', 'shipping-manual', 'cart'] as const;

async function withCommerce(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    for (const name of commerceDeps) {
      const loaded = await host.load(path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    await run(host);
  } finally {
    await host.close();
  }
}

test('free_over drops to zero when the cart subtotal crosses the threshold with no client input', async () => {
  await withCommerce(async (host) => {
    const product = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Threshold Widget',
        handle: 'threshold-widget',
        price_min_minor: '2000',
        available: true,
        variants: [{ sku: 'THR-1', weight_grams: 100, tax_class: 'standard' }],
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
      body: { variant_id: variantId, currency: 'USD', amount: '2000' },
    });

    const zone = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/zones',
      params: {},
      query: {},
      headers: {},
      body: { name: 'US', countries: ['US'] },
    });
    const zoneId = (zone.body as { id: string }).id;
    const free = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/options',
      params: {},
      query: {},
      headers: {},
      body: {
        zone_id: zoneId,
        type: 'free_over',
        label: 'Free over 5000',
        amount: '599',
        currency: 'USD',
        threshold: '5000',
      },
    });
    assert.equal(free.status, 201, JSON.stringify(free.body));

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
      body: { variant_id: variantId, quantity: 2 },
    });

    const below = (await host.callHandler('shipping-manual', 'listRates', {
      order_id: cartId,
      destination: { country: 'US' },
      parcels: [{ weight_grams: 500 }],
    })) as { rates: Array<{ amount: string; label: string }> };
    assert.equal(below.rates[0].amount, '599');

    await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1 },
    });

    const above = (await host.callHandler('shipping-manual', 'listRates', {
      order_id: cartId,
      destination: { country: 'US' },
      parcels: [{ weight_grams: 500 }],
    })) as { rates: Array<{ amount: string; label: string }> };
    assert.equal(above.rates[0].amount, '0');
  });
});

test('zone and option writes emit shipping.zones.changed once; a failed write emits nothing', async () => {
  await withHost(async (host) => {
    const before = (await host.emitted()).filter((event) => event.name === 'shipping.zones.changed');
    const failed = await route(host, 'PUT', '/zones', { name: 'Bad', countries: ['usa'] });
    assert.equal(failed.status, 400);
    assert.equal(
      (await host.emitted()).filter((event) => event.name === 'shipping.zones.changed').length,
      before.length,
    );

    const zone = await putZone(host, { name: 'Canada', countries: ['CA', 'US'] });
    const afterZone = (await host.emitted()).filter((event) => event.name === 'shipping.zones.changed');
    assert.equal(afterZone.length, before.length + 1);
    assert.deepEqual(afterZone.at(-1)?.payload, { kind: 'zone', id: zone.id });

    await putOption(host, {
      zone_id: zone.id,
      type: 'flat',
      label: 'CA Ground',
      amount: '700',
      currency: 'CAD',
    });
    const afterOption = (await host.emitted()).filter((event) => event.name === 'shipping.zones.changed');
    assert.equal(afterOption.length, before.length + 2);
    const optionPayload = afterOption.at(-1)?.payload as { kind: string } | undefined;
    assert.equal(optionPayload?.kind, 'option');

    const regions = await route(host, 'GET', '/store/regions');
    assert.equal(regions.status, 200);
    const items = (regions.body as { items: Array<{ code: string; name: string; planted?: string }> }).items;
    assert.ok(items.some((item) => item.code === 'CA'));
    assert.ok(items.some((item) => item.code === 'US'));
    for (const item of items) {
      assert.deepEqual(Object.keys(item).sort(), ['code', 'name']);
      assert.equal(typeof item.name, 'string');
      assert.ok(item.name.length > 0);
    }
  });
});
