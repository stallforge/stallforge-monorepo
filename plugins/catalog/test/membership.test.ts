import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function post(host: Host, routePath: string, body: Record<string, unknown>): Promise<string> {
  const res = await host.callRoute('catalog', {
    method: 'POST',
    path: routePath,
    params: {},
    query: {},
    headers: {},
    body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return (res.body as { id: string }).id;
}

async function link(host: Host, productId: string, body: Record<string, unknown>) {
  const res = await host.callRoute('catalog', {
    method: 'PUT',
    path: `/products/${productId}/links`,
    params: { id: productId },
    query: {},
    headers: {},
    body,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
}

async function seed(host: Host) {
  const parent = await post(host, '/categories', { name: 'Drinkware', handle: 'drinkware' });
  const child = await post(host, '/categories', { name: 'Mugs', handle: 'mugs', parent_id: parent });
  const collection = await post(host, '/collections', { name: 'Summer', handle: 'summer' });
  const mug = await post(host, '/products', { title: 'Fake Mug', handle: 'fake-mug', variants: [{ sku: 'FM-1' }] });
  const hat = await post(host, '/products', { title: 'Fake Hat', handle: 'fake-hat', variants: [{ sku: 'FH-1' }] });
  const sock = await post(host, '/products', { title: 'Fake Sock', handle: 'fake-sock', variants: [{ sku: 'FS-1' }] });
  await link(host, mug, { category_ids: [child], collection_ids: [], tag_ids: [] });
  await link(host, hat, { category_ids: [], collection_ids: [collection], tag_ids: [] });
  return { parent, child, collection, mug, hat, sock };
}

test('match_products returns only the input products linked to a listed category or collection', async () => {
  await withHost(async (host) => {
    const s = await seed(host);
    const byCategory = await host.callHandler('catalog', 'matchProducts', {
      product_ids: [s.mug, s.hat, s.sock],
      category_ids: [s.child],
    });
    assert.deepEqual(byCategory, { product_ids: [s.mug] });

    const byEither = await host.callHandler('catalog', 'matchProducts', {
      product_ids: [s.sock, s.hat, s.mug],
      category_ids: [s.child],
      collection_ids: [s.collection],
    });
    assert.deepEqual(byEither, { product_ids: [s.hat, s.mug] });

    const none = await host.callHandler('catalog', 'matchProducts', { product_ids: [s.mug, s.hat] });
    assert.deepEqual(none, { product_ids: [] });
  });
});

test('match_products uses direct membership, so a parent category does not match a child product', async () => {
  await withHost(async (host) => {
    const s = await seed(host);
    const result = await host.callHandler('catalog', 'matchProducts', {
      product_ids: [s.mug],
      category_ids: [s.parent],
    });
    assert.deepEqual(result, { product_ids: [] });
  });
});

test('match_products rejects malformed id lists', async () => {
  await withHost(async (host) => {
    const tooMany = Array.from({ length: 101 }, (_, i) => `p${i}`);
    for (const input of [
      { product_ids: 'p1' },
      { product_ids: [''] },
      { product_ids: tooMany },
      { product_ids: ['p1'], category_ids: [1] },
      { product_ids: ['p1'], collection_ids: Array.from({ length: 51 }, (_, i) => `c${i}`) },
    ]) {
      await assert.rejects(
        () => host.callHandler('catalog', 'matchProducts', input as never),
        (error: unknown) => (error as { code?: string }).code === 'bad_input',
      );
    }
  });
});
