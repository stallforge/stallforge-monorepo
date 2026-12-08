import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const catalogDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pricingDir = path.resolve(catalogDir, '../pricing');

async function withCatalog(
  run: (host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>) => Promise<void>,
  { loadPricing = false } = {},
) {
  const host = await createTestkitAdapter().create();
  try {
    if (loadPricing) {
      const pricing = await host.load(pricingDir);
      assert.equal(pricing.state, 'active', pricing.errors.join('; '));
    }
    const loaded = await host.load(catalogDir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function createProduct(
  host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>,
  body: Record<string, unknown>,
) {
  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body as { id: string; variants: Array<{ id: string }> };
}

test('unknown query name is bad_input', async () => {
  await withCatalog(async (host) => {
    const answer = await host.callRoute('catalog', {
      method: 'GET',
      path: '/products',
      params: {},
      query: { mystery: '1' },
      headers: {},
      body: null,
    });
    assert.equal(answer.status, 400);
    assert.equal((answer.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('limit above the page cap returns at most 100 items', async () => {
  await withCatalog(async (host) => {
    for (let i = 0; i < 12; i += 1) {
      await createProduct(host, {
        title: `Cap ${String(i).padStart(2, '0')}`,
        handle: `cap-${String(i).padStart(2, '0')}`,
        status: 'published',
        variants: [{ sku: `CAP-${i}` }],
      });
    }
    const answer = await host.callRoute('catalog', {
      method: 'GET',
      path: '/products',
      params: {},
      query: { limit: '500' },
      headers: {},
      body: null,
    });
    assert.equal(answer.status, 200);
    assert.ok((answer.body as { items: unknown[] }).items.length <= 100);
  });
});

test('paging a 45-product fixture with two filters returns every match once', async () => {
  await withCatalog(async (host) => {
    const category = await host.callRoute('catalog', {
      method: 'POST',
      path: '/categories',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Gear', handle: 'gear' },
    });
    const categoryId = (category.body as { id: string }).id;
    const tag = await host.callRoute('catalog', {
      method: 'POST',
      path: '/tags',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Trail', handle: 'trail' },
    });
    const tagId = (tag.body as { id: string }).id;

    const matching: string[] = [];
    for (let i = 0; i < 45; i += 1) {
      const product = await createProduct(host, {
        title: `Paged ${String(i).padStart(2, '0')}`,
        handle: `paged-${String(i).padStart(2, '0')}`,
        status: 'published',
        available: i % 2 === 0,
        variants: [{ sku: `PG-${i}` }],
      });
      if (i % 2 === 0) {
        await host.callRoute('catalog', {
          method: 'PUT',
          path: `/products/${product.id}/links`,
          params: { id: product.id },
          query: {},
          headers: {},
          body: { category_ids: [categoryId], tag_ids: [tagId] },
        });
        matching.push(product.id);
      }
    }

    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const answer = await host.callRoute('catalog', {
        method: 'GET',
        path: '/products',
        params: {},
        query: {
          category: categoryId,
          tag: tagId,
          available: 'true',
          limit: '20',
          ...(cursor ? { cursor } : {}),
        },
        headers: {},
        body: null,
      });
      assert.equal(answer.status, 200);
      const body = answer.body as { items: Array<{ id: string }>; next_cursor: string | null };
      for (const item of body.items) {
        assert.equal(seen.has(item.id), false, `repeat ${item.id}`);
        seen.add(item.id);
      }
      if (!body.next_cursor) break;
      cursor = body.next_cursor;
    }
    assert.deepEqual([...seen].sort(), [...matching].sort());
  });
});

test('price filters and sorts require currency; money sorts numerically', async () => {
  await withCatalog(
    async (host) => {
      const missing = await host.callRoute('catalog', {
        method: 'GET',
        path: '/products',
        params: {},
        query: { price_min: '100', sort: 'price_asc' },
        headers: {},
        body: null,
      });
      assert.equal(missing.status, 400);
      assert.equal((missing.body as { error: { code: string } }).error.code, 'bad_input');

      const cheap = await createProduct(host, {
        title: 'Nine Hundred',
        handle: 'nine-hundred',
        status: 'published',
        variants: [{ sku: 'P-900' }],
      });
      const dear = await createProduct(host, {
        title: 'One Thousand',
        handle: 'one-thousand',
        status: 'published',
        variants: [{ sku: 'P-1000' }],
      });

      await host.callRoute('pricing', {
        method: 'PUT',
        path: '/prices',
        params: {},
        query: {},
        headers: {},
        body: { variant_id: cheap.variants[0].id, currency: 'USD', amount: '900' },
      });
      await host.callRoute('pricing', {
        method: 'PUT',
        path: '/prices',
        params: {},
        query: {},
        headers: {},
        body: { variant_id: dear.variants[0].id, currency: 'USD', amount: '1000' },
      });

      await host.callHandler('catalog', 'onPriceChanged', {
        variant_id: cheap.variants[0].id,
        currency: 'USD',
      });
      await host.callHandler('catalog', 'onPriceChanged', {
        variant_id: dear.variants[0].id,
        currency: 'USD',
      });

      const asc = await host.callRoute('catalog', {
        method: 'GET',
        path: '/products',
        params: {},
        query: { sort: 'price_asc', currency: 'USD', limit: '10' },
        headers: {},
        body: null,
      });
      assert.equal(asc.status, 200);
      const ascIds = (asc.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
      assert.ok(ascIds.indexOf(cheap.id) < ascIds.indexOf(dear.id));

      const desc = await host.callRoute('catalog', {
        method: 'GET',
        path: '/products',
        params: {},
        query: { sort: 'price_desc', currency: 'USD', limit: '10' },
        headers: {},
        body: null,
      });
      const descIds = (desc.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
      assert.ok(descIds.indexOf(dear.id) < descIds.indexOf(cheap.id));

      const ranged = await host.callRoute('catalog', {
        method: 'GET',
        path: '/products',
        params: {},
        query: { price_min: '900', price_max: '950', currency: 'USD' },
        headers: {},
        body: null,
      });
      assert.equal(ranged.status, 200);
      const rangedIds = (ranged.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
      assert.deepEqual(rangedIds, [cheap.id]);
    },
    { loadPricing: true },
  );
});

test('onStockChanged recomputes product availability idempotently', async () => {
  await withCatalog(async (host) => {
    const product = await createProduct(host, {
      title: 'Stocked',
      handle: 'stocked',
      status: 'published',
      available: true,
      variants: [{ sku: 'STK-1' }],
    });
    await host.callHandler('catalog', 'onStockChanged', {
      variant_id: product.variants[0].id,
      available: false,
    });
    const got = await host.callRoute('catalog', {
      method: 'GET',
      path: `/products/${product.id}`,
      params: { id: product.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((got.body as { available: boolean }).available, false);
    await host.callHandler('catalog', 'onStockChanged', {
      variant_id: product.variants[0].id,
      available: false,
    });
    const again = await host.callRoute('catalog', {
      method: 'GET',
      path: `/products/${product.id}`,
      params: { id: product.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((again.body as { available: boolean }).available, false);
  });
});

test('store product routes return only published fields and hide drafts', async () => {
  await withCatalog(async (host) => {
    const published = await createProduct(host, {
      title: 'Live Mug',
      handle: 'live-mug',
      status: 'published',
      description: 'Shown on the storefront',
      images: ['https://cdn.example/mug.jpg'],
      variants: [{ sku: 'LIVE-1', options: { Size: 'M' }, requires_shipping: true }],
    });
    await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${published.id}/options`,
      params: { id: published.id },
      query: {},
      headers: {},
      body: { values: [{ name: 'Size', value: 'M' }] },
    });
    const tag = await host.callRoute('catalog', {
      method: 'POST',
      path: '/tags',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Outdoor', handle: 'outdoor' },
    });
    assert.equal(tag.status, 201, JSON.stringify(tag.body));
    await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${published.id}/links`,
      params: { id: published.id },
      query: {},
      headers: {},
      body: { tag_ids: [(tag.body as { id: string }).id] },
    });
    const draft = await createProduct(host, {
      title: 'Hidden Mug',
      handle: 'hidden-mug',
      status: 'draft',
      variants: [{ sku: 'HIDE-1' }],
    });

    const listed = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products',
      params: {},
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const items = (listed.body as { items: Array<Record<string, unknown>> }).items;
    assert.deepEqual(
      items.map((item) => item.id),
      [published.id],
    );
    const storeItem = items[0];
    assert.deepEqual(Object.keys(storeItem).sort(), [
      'available',
      'description',
      'handle',
      'id',
      'images',
      'options',
      'price',
      'tags',
      'title',
      'unit_system',
      'variants',
    ]);
    assert.equal(storeItem.status, undefined);
    assert.equal(storeItem.available, true);
    assert.equal(storeItem.price, null);
    assert.equal(storeItem.price_min_minor, undefined);
    assert.equal(storeItem.unit_system, 'metric');
    assert.deepEqual(storeItem.tags, [{ id: (tag.body as { id: string }).id, handle: 'outdoor', name: 'Outdoor' }]);
    assert.deepEqual(storeItem.options, [{ name: 'Size', values: ['M'] }]);
    const variants = storeItem.variants as Array<Record<string, unknown>>;
    assert.equal(variants.length, 1);
    assert.deepEqual(Object.keys(variants[0]).sort(), [
      'dimensions_display',
      'id',
      'options',
      'price',
      'requires_shipping',
      'sku',
      'weight_display',
    ]);
    assert.equal(variants[0].tax_class, undefined);
    assert.equal(variants[0].weight_grams, undefined);

    const got = await host.callRoute('catalog', {
      method: 'GET',
      path: `/store/products/${published.id}`,
      params: { id: published.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(got.status, 200);
    assert.equal((got.body as { handle: string }).handle, 'live-mug');
    assert.equal((got.body as { status?: string }).status, undefined);

    const missing = await host.callRoute('catalog', {
      method: 'GET',
      path: `/store/products/${draft.id}`,
      params: { id: draft.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(missing.status, 404);
  });
});

test('option filter matches option_values rows', async () => {
  await withCatalog(async (host) => {
    const red = await createProduct(host, {
      title: 'Red Mug',
      handle: 'red-mug',
      status: 'published',
      variants: [{ sku: 'RED-1', options: { Color: 'Red' } }],
    });
    await createProduct(host, {
      title: 'Blue Mug',
      handle: 'blue-mug',
      status: 'published',
      variants: [{ sku: 'BLU-1', options: { Color: 'Blue' } }],
    });
    await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${red.id}/options`,
      params: { id: red.id },
      query: {},
      headers: {},
      body: { values: [{ name: 'Color', value: 'Red' }] },
    });

    const answer = await host.callRoute('catalog', {
      method: 'GET',
      path: '/products',
      params: {},
      query: { 'option[Color]': 'Red' },
      headers: {},
      body: null,
    });
    assert.equal(answer.status, 200);
    const ids = (answer.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
    assert.deepEqual(ids, [red.id]);
  });
});
