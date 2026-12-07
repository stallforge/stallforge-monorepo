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
    body: {
      status: 'published',
      variants: [{ sku: `SKU-${String(body.handle)}`, weight_grams: 1 }],
      ...body,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body as { id: string; handle: string; title: string };
}

async function search(
  host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>,
  query: Record<string, string>,
) {
  return host.callRoute('catalog', {
    method: 'GET',
    path: '/store/catalog/search',
    params: {},
    query,
    headers: {},
    body: null,
  });
}

test('search matches title, handle and SKU case-insensitively and hides drafts', async () => {
  await withCatalog(async (host) => {
    await createProduct(host, { title: 'Trail Mug', handle: 'trail-cup' });
    await createProduct(host, {
      title: 'Bowl',
      handle: 'ceramic-bowl',
      variants: [{ sku: 'MUG-SKU', weight_grams: 1 }],
    });
    await createProduct(host, { title: 'Draft Mug', handle: 'draft-mug', status: 'draft' });

    const answer = await search(host, { q: 'mug' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const items = (answer.body as { items: Array<{ handle: string }> }).items;
    const handles = items.map((item) => item.handle).sort();
    assert.deepEqual(handles, ['ceramic-bowl', 'trail-cup']);
  });
});

test('search refuses a query shorter than 2 or longer than 100 characters', async () => {
  await withCatalog(async (host) => {
    const short = await search(host, { q: 'm' });
    assert.equal(short.status, 400);
    assert.equal((short.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'query_too_short');

    const long = await search(host, { q: 'x'.repeat(101) });
    assert.equal(long.status, 400);
    assert.equal((long.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('search ranks exact handle or SKU first, then prefix, then contains', async () => {
  await withCatalog(async (host) => {
    await createProduct(host, { title: 'Alpha Contains Mug Here', handle: 'alpha-contains' });
    await createProduct(host, { title: 'Beta', handle: 'mug-prefix' });
    await createProduct(host, {
      title: 'Gamma',
      handle: 'gamma-exact',
      variants: [{ sku: 'mug', weight_grams: 1 }],
    });

    const answer = await search(host, { q: 'mug' });
    assert.equal(answer.status, 200);
    const handles = (answer.body as { items: Array<{ handle: string }> }).items.map((item) => item.handle);
    assert.deepEqual(handles, ['gamma-exact', 'mug-prefix', 'alpha-contains']);
  });
});

test('search pages with an opaque cursor and visits every match once', async () => {
  await withCatalog(async (host) => {
    for (let i = 0; i < 5; i += 1) {
      await createProduct(host, {
        title: `Mug ${String(i).padStart(2, '0')}`,
        handle: `page-mug-${i}`,
      });
    }
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const answer = await search(host, {
        q: 'mug',
        limit: '2',
        ...(cursor ? { cursor } : {}),
      });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      const body = answer.body as { items: Array<{ id: string }>; next_cursor: string | null };
      for (const item of body.items) {
        assert.equal(seen.has(item.id), false);
        seen.add(item.id);
      }
      pages += 1;
      if (body.next_cursor === null) break;
      cursor = body.next_cursor;
    }
    assert.equal(seen.size, 5);
    assert.ok(pages >= 3);

    const bad = await search(host, { q: 'mug', cursor: 'not-a-cursor' });
    assert.equal(bad.status, 400);
    assert.equal((bad.body as { error: { code: string } }).error.code, 'bad_cursor');
  });
});

test('search reports truncated when the scan limit stops the scan', async () => {
  await withCatalog(async (host) => {
    for (let i = 0; i < 5; i += 1) {
      await createProduct(host, { title: `Scan ${i}`, handle: `scan-${i}` });
    }
    host.setSetting('catalog', 'search_scan_limit', 3);
    const capped = await search(host, { q: 'scan' });
    assert.equal(capped.status, 200, JSON.stringify(capped.body));
    assert.equal((capped.body as { truncated: boolean }).truncated, true);

    host.setSetting('catalog', 'search_scan_limit', 5000);
    const open = await search(host, { q: 'scan' });
    assert.equal(open.status, 200);
    assert.equal((open.body as { truncated: boolean }).truncated, false);
  });
});

test('a SKU-only match returns the product once when two variants match', async () => {
  await withCatalog(async (host) => {
    await createProduct(host, {
      title: 'Plain Bowl',
      handle: 'plain-bowl',
      variants: [
        { sku: 'needle-a', weight_grams: 1 },
        { sku: 'needle-b', weight_grams: 1 },
      ],
    });
    const answer = await search(host, { q: 'needle' });
    assert.equal(answer.status, 200);
    const items = (answer.body as { items: Array<{ handle: string }> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].handle, 'plain-bowl');
  });
});
