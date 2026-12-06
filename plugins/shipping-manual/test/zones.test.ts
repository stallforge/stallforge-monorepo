import assert from 'node:assert/strict';
import test from 'node:test';
import { listRatesFor, type OptionRow, pickZone, priceOption, type ZoneRow, zoneCovers } from '../src/zones.ts';

const zone = (partial: Partial<ZoneRow> & Pick<ZoneRow, 'id' | 'countries'>): ZoneRow => ({
  name: partial.name ?? partial.id,
  regions: partial.regions ?? [],
  active: partial.active ?? true,
  ...partial,
});

const option = (partial: Partial<OptionRow> & Pick<OptionRow, 'id' | 'zone_id' | 'type'>): OptionRow => ({
  label: partial.label ?? partial.id,
  amount: partial.amount ?? '500',
  currency: partial.currency ?? 'USD',
  estimated_days: partial.estimated_days === undefined ? 3 : partial.estimated_days,
  tax_class: partial.tax_class ?? 'standard',
  threshold: partial.threshold ?? null,
  location_id: partial.location_id ?? null,
  sort: partial.sort ?? 0,
  active: partial.active ?? true,
  ...partial,
});

test('a zone covers a destination by country; empty regions means the whole country', () => {
  const us = zone({ id: 'z1', countries: ['US', 'PR'] });
  assert.equal(zoneCovers(us, { country: 'us' }), true);
  assert.equal(zoneCovers(us, { country: 'US', region: 'CA' }), true);
  assert.equal(zoneCovers(us, { country: 'DE' }), false);
});

test('a zone with a region list covers only listed regions', () => {
  const west = zone({ id: 'z2', countries: ['US'], regions: ['CA', 'OR'] });
  assert.equal(zoneCovers(west, { country: 'US', region: 'ca' }), true);
  assert.equal(zoneCovers(west, { country: 'US', region: 'NY' }), false);
  assert.equal(zoneCovers(west, { country: 'US' }), false);
});

test('a region-specific zone beats a country-only zone; ties go to the lowest id', () => {
  const country = zone({ id: 'z-b', countries: ['US'] });
  const region = zone({ id: 'z-a', countries: ['US'], regions: ['CA'] });
  const other = zone({ id: 'z-c', countries: ['US'], regions: ['CA'] });
  assert.equal(pickZone([country, region], { country: 'US', region: 'CA' })?.id, 'z-a');
  assert.equal(pickZone([other, region], { country: 'US', region: 'CA' })?.id, 'z-a');
  assert.equal(pickZone([country], { country: 'US', region: 'NY' })?.id, 'z-b');
  assert.equal(pickZone([country, region], { country: 'JP' }), null);
});

test('flat keeps its amount; pickup is zero; free_over drops to zero at the threshold', () => {
  const flat = option({ id: 'o1', zone_id: 'z1', type: 'flat', amount: '799' });
  const pickup = option({ id: 'o2', zone_id: 'z1', type: 'pickup', amount: '0', location_id: 'main' });
  const free = option({
    id: 'o3',
    zone_id: 'z1',
    type: 'free_over',
    amount: '599',
    threshold: '5000',
  });
  assert.equal(priceOption(flat, { subtotal: '100', currency: 'USD' }), '799');
  assert.equal(priceOption(pickup, { subtotal: '100', currency: 'USD' }), '0');
  assert.equal(priceOption(free, { subtotal: '4999', currency: 'USD' }), '599');
  assert.equal(priceOption(free, { subtotal: '5000', currency: 'USD' }), '0');
  assert.equal(priceOption(free, null), '599');
});

test('options in another currency are omitted when the cart currency is known', () => {
  const eur = option({ id: 'o1', zone_id: 'z1', type: 'flat', amount: '400', currency: 'EUR' });
  assert.equal(priceOption(eur, { subtotal: '100', currency: 'USD' }), null);
  assert.equal(priceOption(eur, null), '400');
});

test('listRatesFor returns the winning zone options in sort order; unmatched is empty', () => {
  const zones = [zone({ id: 'z-us', countries: ['US'] }), zone({ id: 'z-ca', countries: ['US'], regions: ['CA'] })];
  const options = [
    option({ id: 'slow', zone_id: 'z-us', type: 'flat', amount: '300', sort: 2, label: 'Slow' }),
    option({ id: 'fast', zone_id: 'z-ca', type: 'flat', amount: '900', sort: 0, label: 'Fast' }),
    option({ id: 'mid', zone_id: 'z-ca', type: 'flat', amount: '600', sort: 1, label: 'Mid' }),
    option({ id: 'eur', zone_id: 'z-ca', type: 'flat', amount: '100', currency: 'EUR', sort: 3 }),
  ];
  const ca = listRatesFor(
    zones,
    options,
    { country: 'US', region: 'CA' },
    {
      subtotal: '100',
      currency: 'USD',
    },
  );
  assert.deepEqual(
    ca.map((rate) => rate.rate_id),
    ['fast', 'mid'],
  );
  assert.equal(ca[0].label, 'Fast');
  assert.equal(ca[0].amount, '900');
  assert.deepEqual(listRatesFor(zones, options, { country: 'JP' }, null), []);
});
