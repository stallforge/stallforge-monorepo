import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function withHost(
  run: (host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>) => Promise<void>,
) {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

test('create and update accept full product fields; duplicate handle is conflict; bad handle is bad_input', async () => {
  await withHost(async (host) => {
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
        description: 'Plain text only',
        images: ['file_1', 'file_2'],
        variants: [{ sku: 'MUG-1', requires_shipping: true, weight_grams: 350 }],
      },
    });
    assert.equal(created.status, 201);
    const product = created.body as {
      id: string;
      description: string;
      images: string[];
      status: string;
    };
    assert.equal(product.description, 'Plain text only');
    assert.deepEqual(product.images, ['file_1', 'file_2']);
    assert.equal(product.status, 'published');

    const updated = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${product.id}`,
      params: { id: product.id },
      query: {},
      headers: {},
      body: {
        title: 'Trail Mug XL',
        handle: 'trail-mug',
        status: 'draft',
        description: 'Updated copy',
        images: ['file_3'],
      },
    });
    assert.equal(updated.status, 200);
    assert.equal((updated.body as { title: string }).title, 'Trail Mug XL');
    assert.equal((updated.body as { description: string }).description, 'Updated copy');
    assert.deepEqual((updated.body as { images: string[] }).images, ['file_3']);

    const dup = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Other',
        handle: 'trail-mug',
        variants: [{ sku: 'MUG-2' }],
      },
    });
    assert.equal(dup.status, 409);
    assert.equal((dup.body as { error: { code: string } }).error.code, 'conflict');

    const badHandle = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Bad',
        handle: 'Bad Handle!',
        variants: [{ sku: 'BAD-1' }],
      },
    });
    assert.equal(badHandle.status, 400);
    assert.equal((badHandle.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('variant options, shipping flag and integer dimensions; decimal weight is bad_input', async () => {
  await withHost(async (host) => {
    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Sized Tee',
        handle: 'sized-tee',
        status: 'draft',
        variants: [
          {
            sku: 'TEE-S',
            options: { Size: 'S', Color: 'Blue' },
            requires_shipping: false,
            weight_grams: 120,
            length_mm: 300,
            width_mm: 200,
            height_mm: 10,
          },
        ],
      },
    });
    assert.equal(created.status, 201);
    const variant = (created.body as { variants: Array<Record<string, unknown>> }).variants[0];
    assert.deepEqual(variant.options, { Size: 'S', Color: 'Blue' });
    assert.equal(variant.requires_shipping, false);
    assert.equal(variant.weight_grams, 120);
    assert.equal(variant.length_mm, 300);
    assert.equal(variant.width_mm, 200);
    assert.equal(variant.height_mm, 10);
    assert.equal(variant.tax_class, 'standard');

    const badWeight = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Heavy',
        handle: 'heavy-item',
        variants: [{ sku: 'HVY-1', weight_grams: 12.5 }],
      },
    });
    assert.equal(badWeight.status, 400);
    assert.equal((badWeight.body as { error: { code: string } }).error.code, 'bad_input');

    const badUnit = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Suffix',
        handle: 'suffix-item',
        variants: [{ sku: 'SFX-1', weight_grams: '350g' }],
      },
    });
    assert.equal(badUnit.status, 400);
    assert.equal((badUnit.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('categories collections tags and product types have create get list delete; delete clears product links', async () => {
  await withHost(async (host) => {
    const category = await host.callRoute('catalog', {
      method: 'POST',
      path: '/categories',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Drinkware', handle: 'drinkware' },
    });
    assert.equal(category.status, 201);
    const categoryId = (category.body as { id: string }).id;

    const child = await host.callRoute('catalog', {
      method: 'POST',
      path: '/categories',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Mugs', handle: 'mugs', parent_id: categoryId },
    });
    assert.equal(child.status, 201);
    assert.equal((child.body as { parent_id: string }).parent_id, categoryId);

    const collection = await host.callRoute('catalog', {
      method: 'POST',
      path: '/collections',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Summer', handle: 'summer' },
    });
    assert.equal(collection.status, 201);
    const collectionId = (collection.body as { id: string }).id;

    const tag = await host.callRoute('catalog', {
      method: 'POST',
      path: '/tags',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Outdoor', handle: 'outdoor' },
    });
    assert.equal(tag.status, 201);
    const tagId = (tag.body as { id: string }).id;

    const productType = await host.callRoute('catalog', {
      method: 'POST',
      path: '/product-types',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Hard goods', handle: 'hard-goods' },
    });
    assert.equal(productType.status, 201);
    const typeId = (productType.body as { id: string }).id;

    const listedCats = await host.callRoute('catalog', {
      method: 'GET',
      path: '/categories',
      params: {},
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(listedCats.status, 200);
    assert.ok((listedCats.body as { items: unknown[] }).items.length >= 2);

    const gotType = await host.callRoute('catalog', {
      method: 'GET',
      path: `/product-types/${typeId}`,
      params: { id: typeId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(gotType.status, 200);
    assert.equal((gotType.body as { handle: string }).handle, 'hard-goods');

    const product = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Linked Mug',
        handle: 'linked-mug',
        product_type_id: typeId,
        variants: [{ sku: 'LM-1' }],
      },
    });
    assert.equal(product.status, 201);
    const productId = (product.body as { id: string }).id;
    assert.equal((product.body as { product_type_id: string }).product_type_id, typeId);

    const linked = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${productId}/links`,
      params: { id: productId },
      query: {},
      headers: {},
      body: {
        category_ids: [categoryId],
        collection_ids: [collectionId],
        tag_ids: [tagId],
      },
    });
    assert.equal(linked.status, 200);

    const deleted = await host.callRoute('catalog', {
      method: 'DELETE',
      path: `/categories/${categoryId}`,
      params: { id: categoryId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(deleted.status, 200);

    const after = await host.callRoute('catalog', {
      method: 'GET',
      path: `/products/${productId}`,
      params: { id: productId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(after.status, 200);
    assert.deepEqual((after.body as { category_ids: string[] }).category_ids, []);
    assert.deepEqual((after.body as { collection_ids: string[] }).collection_ids, [collectionId]);
    assert.deepEqual((after.body as { tag_ids: string[] }).tag_ids, [tagId]);
  });
});

test('product links refuse unknown ids; option values replace in one batch', async () => {
  await withHost(async (host) => {
    const product = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Option Mug',
        handle: 'option-mug',
        variants: [{ sku: 'OM-1', options: { Size: 'M' } }],
      },
    });
    assert.equal(product.status, 201);
    const productId = (product.body as { id: string }).id;

    const missing = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${productId}/links`,
      params: { id: productId },
      query: {},
      headers: {},
      body: { category_ids: ['missing-category-id'] },
    });
    assert.equal(missing.status, 404);
    assert.equal((missing.body as { error: { code: string } }).error.code, 'not_found');

    const options = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${productId}/options`,
      params: { id: productId },
      query: {},
      headers: {},
      body: {
        values: [
          { name: 'Size', value: 'L' },
          { name: 'Color', value: 'Red' },
        ],
      },
    });
    assert.equal(options.status, 200);
    const listed = (options.body as { values: Array<{ name: string; value: string }> }).values;
    assert.equal(listed.length, 2);
    assert.ok(listed.some((row) => row.name === 'Size' && row.value === 'L'));
    assert.ok(listed.some((row) => row.name === 'Color' && row.value === 'Red'));

    const replaced = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${productId}/options`,
      params: { id: productId },
      query: {},
      headers: {},
      body: { values: [{ name: 'Size', value: 'XL' }] },
    });
    assert.equal(replaced.status, 200);
    const after = (replaced.body as { values: Array<{ name: string; value: string }> }).values;
    assert.equal(after.length, 1);
    assert.equal(after[0].name, 'Size');
    assert.equal(after[0].value, 'XL');
  });
});
