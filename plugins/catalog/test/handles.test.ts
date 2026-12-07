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
    const pricing = await host.load(pricingDir);
    assert.equal(pricing.state, 'active', pricing.errors.join('; '));
    const loaded = await host.load(catalogDir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function createPublished(
  host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>,
  body: Record<string, unknown>,
) {
  const created = await host.callRoute('catalog', {
    method: 'POST',
    path: '/products',
    params: {},
    query: {},
    headers: {},
    body: {
      status: 'published',
      variants: [{ sku: `SKU-${String(body.handle)}`, requires_shipping: true, weight_grams: 100 }],
      ...body,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body as { id: string; handle: string; version: number };
}

async function renameProduct(
  host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>,
  id: string,
  handle: string,
) {
  return host.callRoute('catalog', {
    method: 'PUT',
    path: `/products/${id}`,
    params: { id },
    query: {},
    headers: {},
    body: { handle },
  });
}

async function listRedirects(
  host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>,
  kind = 'product',
) {
  const listed = await host.callRoute('catalog', {
    method: 'GET',
    path: '/handle-redirects',
    params: {},
    query: { kind },
    headers: {},
    body: null,
  });
  assert.equal(listed.status, 200);
  return (listed.body as { items: Array<{ id: string; kind: string; old_handle: string; entity_id: string }> }).items;
}

test('renaming a product writes a redirect in one batch; a concurrent stale rename fails without a second row', async () => {
  await withCatalog(async (host) => {
    const product = await createPublished(host, { title: 'Old Mug', handle: 'old-mug' });
    const renamed = await renameProduct(host, product.id, 'new-mug');
    assert.equal(renamed.status, 200);
    const rows = await listRedirects(host);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, 'product');
    assert.equal(rows[0].old_handle, 'old-mug');
    assert.equal(rows[0].entity_id, product.id);

    const races = await Promise.all([
      renameProduct(host, product.id, 'race-a'),
      renameProduct(host, product.id, 'race-b'),
    ]);
    const codes = races.map((answer) => {
      if (answer.status === 200) return 'ok';
      return (answer.body as { error?: { code?: string } }).error?.code ?? `status-${answer.status}`;
    });
    assert.ok(codes.includes('ok'), JSON.stringify(codes));
    assert.ok(codes.includes('version_conflict'), JSON.stringify(codes));
    const afterRace = await listRedirects(host);
    const forEntity = afterRace.filter((row) => row.entity_id === product.id);
    assert.equal(forEntity.length, 2);
  });
});

test('GET by-handle answers 301 for an old handle and 200 for the live handle', async () => {
  await withCatalog(async (host) => {
    const product = await createPublished(host, { title: 'Mug', handle: 'old-mug' });
    assert.equal((await renameProduct(host, product.id, 'new-mug')).status, 200);

    const moved = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products/by-handle/old-mug',
      params: { handle: 'old-mug' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(moved.status, 301);
    assert.equal(moved.headers?.location, '/plugins/catalog/store/products/by-handle/new-mug');
    assert.deepEqual(moved.body, {
      redirect: { kind: 'product', from: 'old-mug', handle: 'new-mug', id: product.id },
    });

    const live = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products/by-handle/new-mug',
      params: { handle: 'new-mug' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(live.status, 200);
    const byId = await host.callRoute('catalog', {
      method: 'GET',
      path: `/store/products/${product.id}`,
      params: { id: product.id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(byId.status, 200);
    assert.deepEqual(live.body, byId.body);
  });
});

test('draft, archived, unknown and redirect-to-draft handles answer 404', async () => {
  await withCatalog(async (host) => {
    const draft = await createPublished(host, {
      title: 'Draft Mug',
      handle: 'draft-mug',
      status: 'draft',
    });
    const draftAnswer = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products/by-handle/draft-mug',
      params: { handle: 'draft-mug' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(draftAnswer.status, 404);

    const missing = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products/by-handle/no-such',
      params: { handle: 'no-such' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(missing.status, 404);

    const published = await createPublished(host, { title: 'Live', handle: 'will-draft' });
    assert.equal((await renameProduct(host, published.id, 'live-now')).status, 200);
    assert.equal(
      (
        await host.callRoute('catalog', {
          method: 'PUT',
          path: `/products/${published.id}`,
          params: { id: published.id },
          query: {},
          headers: {},
          body: { status: 'draft' },
        })
      ).status,
      200,
    );
    const redirectDraft = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products/by-handle/will-draft',
      params: { handle: 'will-draft' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(redirectDraft.status, 404);
    assert.ok(draft.id);
  });
});

test('renaming back to an earlier handle clears that redirect and answers 200', async () => {
  await withCatalog(async (host) => {
    const product = await createPublished(host, { title: 'Mug', handle: 'old-mug' });
    assert.equal((await renameProduct(host, product.id, 'new-mug')).status, 200);
    assert.equal((await renameProduct(host, product.id, 'old-mug')).status, 200);

    const rows = await listRedirects(host);
    assert.equal(rows.filter((row) => row.old_handle === 'old-mug').length, 0);
    assert.equal(rows.filter((row) => row.old_handle === 'new-mug').length, 1);

    const restored = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products/by-handle/old-mug',
      params: { handle: 'old-mug' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(restored.status, 200);
    assert.equal((restored.body as { handle: string }).handle, 'old-mug');
  });
});

test('two renames leave redirects that resolve straight to the live handle', async () => {
  await withCatalog(async (host) => {
    const product = await createPublished(host, { title: 'Chain', handle: 'handle-a' });
    assert.equal((await renameProduct(host, product.id, 'handle-b')).status, 200);
    assert.equal((await renameProduct(host, product.id, 'handle-c')).status, 200);

    const rows = await listRedirects(host);
    const handles = rows.map((row) => row.old_handle).sort();
    assert.deepEqual(handles, ['handle-a', 'handle-b']);
    assert.ok(rows.every((row) => row.entity_id === product.id));

    const fromA = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/products/by-handle/handle-a',
      params: { handle: 'handle-a' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(fromA.status, 301);
    assert.equal((fromA.body as { redirect: { handle: string } }).redirect.handle, 'handle-c');
    assert.equal(fromA.headers?.location, '/plugins/catalog/store/products/by-handle/handle-c');
  });
});

test('list and delete handle redirects', async () => {
  await withCatalog(async (host) => {
    const product = await createPublished(host, { title: 'List', handle: 'list-old' });
    assert.equal((await renameProduct(host, product.id, 'list-new')).status, 200);
    const rows = await listRedirects(host, 'product');
    assert.equal(rows.length, 1);

    const removed = await host.callRoute('catalog', {
      method: 'DELETE',
      path: `/handle-redirects/${rows[0].id}`,
      params: { id: rows[0].id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { deleted: true });
    assert.equal((await listRedirects(host)).length, 0);
  });
});

test('PUT collections renames with a redirect; by-handle answers 301 then 200; empty update is bad_input', async () => {
  await withCatalog(async (host) => {
    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/collections',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Summer', handle: 'summer-old' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = (created.body as { id: string }).id;

    const empty = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/collections/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: {},
    });
    assert.equal(empty.status, 400);
    assert.equal((empty.body as { error: { code: string } }).error.code, 'bad_input');

    const renamed = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/collections/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: { handle: 'summer-new' },
    });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));

    const moved = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/collections/by-handle/summer-old',
      params: { handle: 'summer-old' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(moved.status, 301);
    assert.equal((moved.body as { redirect: { handle: string; kind: string } }).redirect.handle, 'summer-new');
    assert.equal((moved.body as { redirect: { kind: string } }).redirect.kind, 'collection');

    const live = await host.callRoute('catalog', {
      method: 'GET',
      path: '/store/collections/by-handle/summer-new',
      params: { handle: 'summer-new' },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(live.status, 200);
    assert.deepEqual(live.body, {
      id,
      name: 'Summer',
      handle: 'summer-new',
    });

    const rows = await listRedirects(host, 'collection');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].old_handle, 'summer-old');
  });
});
