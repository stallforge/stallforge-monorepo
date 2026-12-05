import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bootCommerce, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const fixtureDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/seam-probe');

test('seam probe: price, reserve, tax, shipping and payment through the real host on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t, { extraPlugins: [fixtureDir] });
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');

  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const sku = `SEAM-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Seam Probe Widget',
      handle: `seam-probe-${randomBytes(3).toString('hex')}`,
      price_min_minor: '1999',
      available: true,
      variants: [{ sku, weight_grams: 250 }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;

  const priced = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '1999' },
  });
  assert.ok(priced.status === 200 || priced.status === 201, await priced.clone().text());

  const stocked = await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 5,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  assert.ok(stocked.status === 200 || stocked.status === 201, await stocked.clone().text());

  const option = await commerce.call('PUT', '/plugins/shipping-manual/options', {
    body: {
      label: 'US Flat',
      amount: '599',
      currency: 'USD',
      estimated_days: 3,
      countries: ['US'],
    },
  });
  assert.equal(option.status, 201, await option.clone().text());

  const first = await commerce.call('POST', '/plugins/seam-probe/run', {
    body: {
      attempt_id: `attempt-${randomBytes(4).toString('hex')}`,
      currency: 'USD',
      country: 'US',
      order_id: 'seam-order-1',
      unit_price: '1',
      lines: [{ variant_id: variantId, quantity: 2 }],
    },
  });
  assert.equal(first.status, 200, await first.clone().text());
  const body = await first.json();

  assert.equal(body.priced.lines[0].unit_price, '1999', 'unit price comes from the price table');
  assert.notEqual(body.priced.lines[0].unit_price, '1');

  const afterReserve = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  assert.equal(afterReserve.items[0].available, 3);

  assert.equal(body.tax.lines[0].tax, '0');
  assert.equal(body.tax.lines[0].rate_bps, 0);
  assert.equal(body.tax.total_tax, '0');

  assert.equal(body.rates.rates.length, 1);
  assert.equal(body.rates.rates[0].label, 'US Flat');
  assert.equal(body.rates.rates[0].amount, '599');

  assert.equal(body.payment.authorized.status, 'authorized');

  const over = await commerce.call('POST', '/plugins/seam-probe/run', {
    body: {
      attempt_id: `attempt-${randomBytes(4).toString('hex')}`,
      currency: 'USD',
      country: 'US',
      order_id: 'seam-order-2',
      lines: [{ variant_id: variantId, quantity: 10 }],
    },
  });
  assert.equal(over.status, 409, await over.clone().text());
  const overBody = await over.json();
  assert.equal(overBody.error?.code, 'conflict');

  const unchanged = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  assert.equal(unchanged.items[0].available, 3, 'failed reserve leaves stock unchanged');

  await commerce.h.stop();
});
