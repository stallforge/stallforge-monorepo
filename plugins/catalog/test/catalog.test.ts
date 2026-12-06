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
