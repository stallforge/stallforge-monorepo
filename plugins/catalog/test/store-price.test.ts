import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const catalogDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pricingDir = path.resolve(catalogDir, '../pricing');
type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withWorld(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    const pricing = await host.load(pricingDir);
    assert.equal(pricing.state, 'active', pricing.errors.join('; '));
    const catalog = await host.load(catalogDir);
    assert.equal(catalog.state, 'active', catalog.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const route = (
  host: Host,
  plugin: string,
  method: string,
  routePath: string,
  query: Record<string, string> = {},
  body: unknown = null,
  params: Record<string, string> = {},
) => host.callRoute(plugin, { method, path: routePath, params, query, headers: {}, body });

async function product(host: Host, handle: string, skus: string[], available = true) {
  const created = await route(
    host,
    'catalog',
    'POST',
    '/products',
    {},
    {
      title: handle,
      handle,
      status: 'published',
      available,
      variants: skus.map((sku) => ({ sku })),
    },
  );
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body as { id: string; variants: Array<{ id: string }> };
}

async function price(host: Host, variantId: string, currency: string, amount: string) {
  const put = await route(host, 'pricing', 'PUT', '/prices', {}, { variant_id: variantId, currency, amount });
  assert.ok(put.status === 200 || put.status === 201, JSON.stringify(put.body));
  await host.callHandler('catalog', 'onPriceChanged', { variant_id: variantId, currency });
}

const getById = (host: Host, id: string, query: Record<string, string> = {}) =>
  host.callRoute('catalog', {
    method: 'GET',
    path: `/store/products/${id}`,
    params: { id },
    query,
    headers: {},
    body: null,
  });

test('a product by id answers availability, a price range and per-variant prices', async () => {
  await withWorld(async (host) => {
    const mug = await product(host, 'mug', ['M-1', 'M-2']);
    await price(host, mug.variants[0].id, 'INR', '1000');
    await price(host, mug.variants[1].id, 'INR', '1500');

    const answer = await getById(host, mug.id, { currency: 'INR' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const body = answer.body as {
      available: boolean;
      price: unknown;
      variants: Array<{ id: string; price: string | null }>;
    };
    assert.equal(body.available, true);
    assert.deepEqual(body.price, { currency: 'INR', min: '1000', max: '1500' });
    assert.deepEqual(body.variants.map((variant) => variant.price).sort(), ['1000', '1500']);
    assert.equal((answer.body as { price_min_minor?: string }).price_min_minor, undefined);

    const bare = await getById(host, mug.id);
    const bareBody = bare.body as { available: boolean; price: unknown; variants: Array<{ price: string | null }> };
    assert.equal(bareBody.available, true);
    assert.equal(bareBody.price, null);
    assert.ok(bareBody.variants.every((variant) => variant.price === null));
  });
});

test('a missing price, a sold-out flag and a malformed currency', async () => {
  await withWorld(async (host) => {
    const gone = await product(host, 'sold-out', ['S-1'], false);
    const noPrice = await getById(host, gone.id, { currency: 'INR' });
    assert.equal((noPrice.body as { available: boolean }).available, false);
    assert.equal((noPrice.body as { price: unknown }).price, null);

    const mixed = await product(host, 'mixed', ['X-1', 'X-2']);
    await price(host, mixed.variants[0].id, 'INR', '700');
    const partial = await getById(host, mixed.id, { currency: 'INR' });
    const prices = (partial.body as { variants: Array<{ id: string; price: string | null }> }).variants;
    assert.equal(prices.find((variant) => variant.id === mixed.variants[0].id)?.price, '700');
    assert.equal(prices.find((variant) => variant.id === mixed.variants[1].id)?.price, null);

    for (const currency of ['inr', 'INRX', 'IN']) {
      const refused = await getById(host, mixed.id, { currency });
      assert.equal(refused.status, 400, currency);
      assert.equal((refused.body as { error: { code: string } }).error.code, 'bad_input');
    }
  });
});

test('a quantity rule that refuses one unit leaves the variant prices empty and keeps the product price', async () => {
  await withWorld(async (host) => {
    const bulk = await product(host, 'bulk', ['B-1']);
    await price(host, bulk.variants[0].id, 'INR', '400');
    const rule = await route(
      host,
      'pricing',
      'PUT',
      `/quantity-rules/${bulk.variants[0].id}`,
      {},
      { min: 6 },
      { variant_id: bulk.variants[0].id },
    );
    assert.ok(rule.status === 200 || rule.status === 201, JSON.stringify(rule.body));
    const answer = await getById(host, bulk.id, { currency: 'INR' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual((answer.body as { price: unknown }).price, { currency: 'INR', min: '400', max: '400' });
    assert.equal((answer.body as { variants: Array<{ price: string | null }> }).variants[0].price, null);
  });
});

test('list and search carry the product price and no variant prices', async () => {
  await withWorld(async (host) => {
    const lamp = await product(host, 'lamp', ['L-1']);
    await price(host, lamp.variants[0].id, 'INR', '2500');
    const listed = await route(host, 'catalog', 'GET', '/store/products', { currency: 'INR' });
    const item = (
      listed.body as {
        items: Array<{ price: unknown; available: boolean; variants: Array<{ price: unknown }> }>;
      }
    ).items[0];
    assert.deepEqual(item.price, { currency: 'INR', min: '2500', max: '2500' });
    assert.equal(item.available, true);
    assert.equal(item.variants[0].price, null);
    const found = await route(host, 'catalog', 'GET', '/store/catalog/search', { q: 'lamp', currency: 'INR' });
    assert.deepEqual((found.body as { items: Array<{ price: unknown }> }).items[0].price, {
      currency: 'INR',
      min: '2500',
      max: '2500',
    });
    const noCurrency = await route(host, 'catalog', 'GET', '/store/products');
    assert.equal((noCurrency.body as { items: Array<{ price: unknown }> }).items[0].price, null);

    const refused = await route(host, 'catalog', 'GET', '/store/products', { currency: 'inr' });
    assert.equal(refused.status, 400);
    assert.equal((refused.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('by-handle carries variant prices; list price_asc order is unchanged', async () => {
  await withWorld(async (host) => {
    const cheap = await product(host, 'cheap-cup', ['C-1']);
    const dear = await product(host, 'dear-cup', ['DEAR-1']);
    await price(host, cheap.variants[0].id, 'INR', '500');
    await price(host, dear.variants[0].id, 'INR', '900');

    const byHandle = await route(
      host,
      'catalog',
      'GET',
      '/store/products/by-handle/cheap-cup',
      { currency: 'INR' },
      null,
      { handle: 'cheap-cup' },
    );
    assert.equal(byHandle.status, 200, JSON.stringify(byHandle.body));
    const handleBody = byHandle.body as {
      available: boolean;
      price: unknown;
      variants: Array<{ price: string | null }>;
    };
    assert.equal(handleBody.available, true);
    assert.deepEqual(handleBody.price, { currency: 'INR', min: '500', max: '500' });
    assert.equal(handleBody.variants[0].price, '500');

    const sorted = await route(host, 'catalog', 'GET', '/store/products', {
      currency: 'INR',
      sort: 'price_asc',
    });
    assert.equal(sorted.status, 200, JSON.stringify(sorted.body));
    const ids = (sorted.body as { items: Array<{ id: string; price: unknown }> }).items.map((item) => item.id);
    assert.ok(ids.indexOf(cheap.id) < ids.indexOf(dear.id));
    assert.deepEqual((sorted.body as { items: Array<{ price: unknown }> }).items[0].price, {
      currency: 'INR',
      min: '500',
      max: '500',
    });

    // Testkit host has no response cache; assert query-shaped answers differ by currency only.
    const withCurrency = await getById(host, cheap.id, { currency: 'INR' });
    const withoutCurrency = await getById(host, cheap.id);
    assert.deepEqual((withCurrency.body as { price: unknown }).price, {
      currency: 'INR',
      min: '500',
      max: '500',
    });
    assert.equal((withoutCurrency.body as { price: unknown }).price, null);
  });
});

test('the staff product answer is unchanged', async () => {
  await withWorld(async (host) => {
    const staffProduct = await product(host, 'staff-view', ['T-1']);
    const staff = await host.callRoute('catalog', {
      method: 'GET',
      path: `/products/${staffProduct.id}`,
      params: { id: staffProduct.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(staff.status, 200, JSON.stringify(staff.body));
    assert.equal((staff.body as { price?: unknown }).price, undefined);
  });
});
