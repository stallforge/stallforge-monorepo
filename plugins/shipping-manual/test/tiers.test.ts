import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { validateTiers } from '../src/tiers.ts';
import { type OptionRow, priceOption, type TierRow, tierFor } from '../src/zones.ts';

const shippingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function withShipping(
  run: (host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>) => Promise<void>,
) {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(shippingDir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const sampleTiers: TierRow[] = [
  { option_id: 'opt', min_weight_grams: 0, max_weight_grams: 1000, amount: '500' },
  { option_id: 'opt', min_weight_grams: 1000, max_weight_grams: null, amount: '900' },
];

test('tierFor picks inclusive min and exclusive max; zero uses the first tier', () => {
  assert.equal(tierFor(sampleTiers, 999)?.amount, '500');
  assert.equal(tierFor(sampleTiers, 1000)?.amount, '900');
  assert.equal(tierFor(sampleTiers, 0)?.amount, '500');
});

test('priceOption prices weight_tier from tiers and omits on currency mismatch', () => {
  const option: OptionRow = {
    id: 'opt',
    zone_id: 'z',
    type: 'weight_tier',
    label: 'By weight',
    amount: '0',
    currency: 'USD',
    estimated_days: 3,
    tax_class: 'standard',
    threshold: null,
    location_id: null,
    sort: 0,
    active: true,
  };
  assert.equal(priceOption(option, { subtotal: '1000', currency: 'USD' }, 999, sampleTiers), '500');
  assert.equal(priceOption(option, { subtotal: '1000', currency: 'USD' }, 1000, sampleTiers), '900');
  assert.equal(priceOption(option, { subtotal: '1000', currency: 'EUR' }, 1000, sampleTiers), null);
  assert.equal(priceOption(option, { subtotal: '1000', currency: 'USD' }, 50, []), null);
});

test('validateTiers enforces contiguous open-ended ladders', () => {
  assert.deepEqual(
    validateTiers([
      { min_weight_grams: 0, max_weight_grams: 1000, amount: '500' },
      { min_weight_grams: 1000, max_weight_grams: null, amount: '900' },
    ]),
    [
      { min_weight_grams: 0, max_weight_grams: 1000, amount: '500' },
      { min_weight_grams: 1000, max_weight_grams: null, amount: '900' },
    ],
  );
  const badCases = [
    [{ min_weight_grams: 10, max_weight_grams: null, amount: '1' }],
    [
      { min_weight_grams: 0, max_weight_grams: 100, amount: '1' },
      { min_weight_grams: 50, max_weight_grams: null, amount: '2' },
    ],
    [
      { min_weight_grams: 0, max_weight_grams: 100, amount: '1' },
      { min_weight_grams: 200, max_weight_grams: null, amount: '2' },
    ],
    [
      { min_weight_grams: 0, max_weight_grams: null, amount: '1' },
      { min_weight_grams: 0, max_weight_grams: null, amount: '2' },
    ],
    [
      { min_weight_grams: 0, max_weight_grams: 100, amount: '1' },
      { min_weight_grams: 100, max_weight_grams: 200, amount: '2' },
    ],
    [
      { min_weight_grams: 0, max_weight_grams: 100, amount: '1' },
      { min_weight_grams: 100, max_weight_grams: null, amount: '2' },
      { min_weight_grams: 100, max_weight_grams: null, amount: '3' },
    ],
    Array.from({ length: 25 }, (_, i) => ({
      min_weight_grams: i === 0 ? 0 : i * 10,
      max_weight_grams: i === 24 ? null : (i + 1) * 10,
      amount: '1',
    })),
    [{ min_weight_grams: 0, max_weight_grams: null, amount: 12 }],
  ];
  for (const raw of badCases) {
    assert.throws(
      () => validateTiers(raw),
      (error: { code?: string }) => error.code === 'bad_input',
    );
  }
});

test('putTiers replaces tiers atomically and listRates prices by parcel weight', async () => {
  await withShipping(async (host) => {
    const zone = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/zones',
      params: {},
      query: {},
      headers: {},
      body: { name: 'US', countries: ['US'] },
    });
    assert.equal(zone.status, 201);
    const zoneId = (zone.body as { id: string }).id;

    const badAmount = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/options',
      params: {},
      query: {},
      headers: {},
      body: {
        zone_id: zoneId,
        type: 'weight_tier',
        label: 'Heavy',
        amount: '100',
        currency: 'USD',
      },
    });
    assert.equal(badAmount.status, 400);

    const option = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/options',
      params: {},
      query: {},
      headers: {},
      body: {
        zone_id: zoneId,
        type: 'weight_tier',
        label: 'Heavy',
        amount: '0',
        currency: 'USD',
      },
    });
    assert.equal(option.status, 201, JSON.stringify(option.body));
    const optionId = (option.body as { id: string }).id;

    const first = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: `/options/${optionId}/tiers`,
      params: { id: optionId },
      query: {},
      headers: {},
      body: {
        tiers: [
          { min_weight_grams: 0, max_weight_grams: 1000, amount: '500' },
          { min_weight_grams: 1000, max_weight_grams: null, amount: '900' },
        ],
      },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));

    const failing = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: `/options/${optionId}/tiers`,
      params: { id: optionId },
      query: {},
      headers: {},
      body: {
        tiers: [{ min_weight_grams: 10, max_weight_grams: null, amount: '1' }],
      },
    });
    assert.equal(failing.status, 400);
    const listed = await host.callRoute('shipping-manual', {
      method: 'GET',
      path: `/options/${optionId}/tiers`,
      params: { id: optionId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(listed.status, 200);
    assert.equal((listed.body as { items: unknown[] }).items.length, 2);

    const light = await host.callHandler('shipping-manual', 'listRates', {
      destination: { country: 'US' },
      parcels: [{ weight_grams: 999 }],
    });
    assert.equal((light as { rates: Array<{ amount: string }> }).rates[0].amount, '500');

    const heavy = await host.callHandler('shipping-manual', 'listRates', {
      destination: { country: 'US' },
      parcels: [{ weight_grams: 600 }, { weight_grams: 500 }],
    });
    assert.equal((heavy as { rates: Array<{ amount: string }> }).rates[0].amount, '900');

    const mismatch = await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: '/options',
      params: {},
      query: {},
      headers: {},
      body: {
        zone_id: zoneId,
        type: 'weight_tier',
        label: 'EUR',
        amount: '0',
        currency: 'EUR',
      },
    });
    const eurId = (mismatch.body as { id: string }).id;
    await host.callRoute('shipping-manual', {
      method: 'PUT',
      path: `/options/${eurId}/tiers`,
      params: { id: eurId },
      query: {},
      headers: {},
      body: {
        tiers: [{ min_weight_grams: 0, max_weight_grams: null, amount: '100' }],
      },
    });

    const deleted = await host.callRoute('shipping-manual', {
      method: 'DELETE',
      path: `/options/${optionId}`,
      params: { id: optionId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(deleted.status, 200);
    const gone = await host.callRoute('shipping-manual', {
      method: 'GET',
      path: `/options/${optionId}/tiers`,
      params: { id: optionId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(gone.status, 404);
  });
});
