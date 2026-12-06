import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('createProduct writes a product and variants; list and get read them back', async () => {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));

    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Trail Mug',
        handle: 'trail-mug',
        status: 'published',
        price_min_minor: '1200',
        available: true,
        variants: [{ sku: 'MUG-1', requires_shipping: true, weight_grams: 350 }],
      },
    });
    assert.equal(created.status, 201);
    const product = created.body as {
      id: string;
      handle: string;
      variants: Array<{ id: string; sku: string; tax_class: string }>;
    };
    assert.equal(product.handle, 'trail-mug');
    assert.equal(product.variants.length, 1);
    assert.equal(product.variants[0].sku, 'MUG-1');
    assert.equal(product.variants[0].tax_class, 'standard');

    const listed = await host.callRoute('catalog', {
      method: 'GET',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(listed.status, 200);
    assert.equal((listed.body as { items: unknown[] }).items.length, 1);

    const got = await host.callRoute('catalog', {
      method: 'GET',
      path: `/products/${product.id}`,
      params: { id: product.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(got.status, 200);
    assert.equal((got.body as { id: string }).id, product.id);

    const variants = await host.callHandler('catalog', 'getVariants', { ids: [product.variants[0].id] });
    const item = (
      variants as {
        items: Array<{
          product_title: string;
          requires_shipping: boolean;
          weight_grams: number;
          tax_class: string;
        }>;
      }
    ).items[0];
    assert.equal(item.product_title, 'Trail Mug');
    assert.equal(item.requires_shipping, true);
    assert.equal(item.weight_grams, 350);
    assert.equal(item.tax_class, 'standard');
  } finally {
    await host.close();
  }
});

test('variant tax_class defaults to standard when omitted', async () => {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Plain Tee',
        handle: 'plain-tee',
        variants: [{ sku: 'TEE-1' }],
      },
    });
    assert.equal(created.status, 201);
    const body = created.body as { variants: Array<{ tax_class: string }> };
    assert.equal(body.variants[0].tax_class, 'standard');
  } finally {
    await host.close();
  }
});

test('successful catalog writes emit one catalog.changed; a failed write emits nothing', async () => {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));

    const beforeFail = (await host.emitted()).filter((event) => event.name === 'catalog.changed');
    const failed = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: { title: 'No Variants', handle: 'no-variants' },
    });
    assert.equal(failed.status, 400);
    assert.equal((failed.body as { error: { code: string } }).error.code, 'bad_input');
    const afterFail = (await host.emitted()).filter((event) => event.name === 'catalog.changed');
    assert.equal(afterFail.length, beforeFail.length);

    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Cached Mug',
        handle: 'cached-mug',
        status: 'published',
        variants: [{ sku: 'CM-1', requires_shipping: true, weight_grams: 300 }],
      },
    });
    assert.equal(created.status, 201);
    const productId = (created.body as { id: string }).id;
    const afterCreate = (await host.emitted()).filter((event) => event.name === 'catalog.changed');
    assert.equal(afterCreate.length, beforeFail.length + 1);
    assert.deepEqual(afterCreate.at(-1)?.payload, { kind: 'product', id: productId });

    const category = await host.callRoute('catalog', {
      method: 'POST',
      path: '/categories',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Drinkware', handle: 'drinkware', secret_field: 'planted' },
    });
    assert.equal(category.status, 201);
    const categoryId = (category.body as { id: string }).id;
    const afterCategory = (await host.emitted()).filter((event) => event.name === 'catalog.changed');
    assert.equal(afterCategory.length, beforeFail.length + 2);
    assert.deepEqual(afterCategory.at(-1)?.payload, { kind: 'category', id: categoryId });

    const storeCategories = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/categories',
      params: {},
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(storeCategories.status, 200);
    const items = (storeCategories.body as { items: Array<Record<string, unknown>> }).items;
    assert.equal(items.length, 1);
    assert.deepEqual(Object.keys(items[0]).sort(), ['handle', 'id', 'name', 'parent_id']);
    assert.equal(items[0].secret_field, undefined);

    const collection = await host.callRoute('catalog', {
      method: 'POST',
      path: '/collections',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Mugs', handle: 'mugs' },
    });
    assert.equal(collection.status, 201);
    const storeCollections = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/collections',
      params: {},
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(storeCollections.status, 200);
    assert.equal((storeCollections.body as { items: unknown[] }).items.length, 1);
  } finally {
    await host.close();
  }
});
