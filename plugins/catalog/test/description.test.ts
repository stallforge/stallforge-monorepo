import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const catalogDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pricingDir = path.resolve(catalogDir, '../pricing');

async function withCatalog(
  run: (host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>) => Promise<void>,
) {
  const host = await createTestkitAdapter().create();
  try {
    assert.equal((await host.load(pricingDir)).state, 'active');
    assert.equal((await host.load(catalogDir)).state, 'active');
    await run(host);
  } finally {
    await host.close();
  }
}

test('create and update refuse descriptions that contain <; Markdown without it is accepted', async () => {
  await withCatalog(async (host) => {
    const html = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Html Mug',
        handle: 'html-mug',
        description: '<b>bold</b>',
        variants: [{ sku: 'HTML-1', weight_grams: 1 }],
      },
    });
    assert.equal(html.status, 400);
    assert.equal((html.body as { error: { code: string; details?: { reason?: string } } }).error.code, 'bad_input');
    assert.equal(
      (html.body as { error: { details?: { reason?: string } } }).error.details?.reason,
      'description_format_invalid',
    );

    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Md Mug',
        handle: 'md-mug',
        description: '**bold** and `code`',
        variants: [{ sku: 'MD-1', weight_grams: 1 }],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = (created.body as { id: string }).id;

    const updateHtml = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: { description: '<b>bold</b>' },
    });
    assert.equal(updateHtml.status, 400);
    assert.equal(
      (updateHtml.body as { error: { details?: { reason?: string } } }).error.details?.reason,
      'description_format_invalid',
    );

    const clear = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: { description: null },
    });
    assert.equal(clear.status, 200);
    assert.equal((clear.body as { description: unknown }).description, null);

    const absent = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'No Desc',
        handle: 'no-desc',
        variants: [{ sku: 'ND-1', weight_grams: 1 }],
      },
    });
    assert.equal(absent.status, 201);
  });
});
