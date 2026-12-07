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

test('origin country and customs code normalize; invalid values are bad_input', async () => {
  await withCatalog(async (host) => {
    const ok = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Customs Mug',
        handle: 'customs-mug',
        status: 'published',
        variants: [
          {
            sku: 'CUS-1',
            weight_grams: 100,
            origin_country: 'in',
            customs_code: '7323.93.00',
          },
        ],
      },
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const variant = (ok.body as { variants: Array<Record<string, unknown>> }).variants[0];
    assert.equal(variant.origin_country, 'IN');
    assert.equal(variant.customs_code, '73239300');

    for (const bad of [
      { origin_country: 'India' },
      { origin_country: 'I1' },
      { customs_code: '12' },
      { customs_code: 'abcdefgh' },
    ]) {
      const answer = await host.callRoute('catalog', {
        method: 'POST',
        path: '/products',
        params: {},
        query: {},
        headers: {},
        body: {
          title: `Bad ${JSON.stringify(bad)}`,
          handle: `bad-${Math.random().toString(36).slice(2, 8)}`,
          variants: [{ sku: `BAD-${Math.random().toString(36).slice(2, 6)}`, weight_grams: 1, ...bad }],
        },
      });
      assert.equal(answer.status, 400, JSON.stringify(bad));
    }

    const cleared = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${(ok.body as { id: string }).id}/variants/${variant.id}`,
      params: { id: (ok.body as { id: string }).id, variant_id: String(variant.id) },
      query: {},
      headers: {},
      body: { origin_country: null, customs_code: null },
    });
    assert.equal(cleared.status, 200);
    assert.equal((cleared.body as { origin_country: unknown }).origin_country, null);
    assert.equal((cleared.body as { customs_code: unknown }).customs_code, null);
  });
});

test('volumetric weight stores ceil division; dimensions and weight validate', async () => {
  await withCatalog(async (host) => {
    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Box',
        handle: 'vol-box',
        status: 'published',
        variants: [
          {
            sku: 'VOL-1',
            weight_grams: 300,
            length_mm: 300,
            width_mm: 300,
            height_mm: 300,
          },
        ],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(
      (created.body as { variants: Array<{ volumetric_weight_grams: number }> }).variants[0].volumetric_weight_grams,
      5400,
    );

    const missing = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Partial',
        handle: 'vol-partial',
        variants: [{ sku: 'VOL-2', weight_grams: 100, length_mm: 100, width_mm: 100 }],
      },
    });
    assert.equal(missing.status, 201);
    assert.equal(
      (missing.body as { variants: Array<{ volumetric_weight_grams: unknown }> }).variants[0].volumetric_weight_grams,
      null,
    );

    const over = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Over',
        handle: 'vol-over',
        variants: [{ sku: 'VOL-3', weight_grams: 1, length_mm: 100001 }],
      },
    });
    assert.equal(over.status, 400);

    for (const weight of [-1, 1.5]) {
      const bad = await host.callRoute('catalog', {
        method: 'POST',
        path: '/products',
        params: {},
        query: {},
        headers: {},
        body: {
          title: `W ${weight}`,
          handle: `w-${String(weight).replace('.', 'p')}`,
          variants: [{ sku: `W-${String(weight)}`, weight_grams: weight }],
        },
      });
      assert.equal(bad.status, 400);
    }

    const zero = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Zero',
        handle: 'vol-zero',
        variants: [{ sku: 'VOL-0', weight_grams: 0 }],
      },
    });
    assert.equal(zero.status, 201);
  });
});

test('PUT variant updates weight and recomputes volumetric weight; wrong product and stale version fail', async () => {
  await withCatalog(async (host) => {
    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Edit',
        handle: 'edit-var',
        status: 'published',
        variants: [{ sku: 'ED-1', weight_grams: 100, length_mm: 100, width_mm: 100, height_mm: 100 }],
      },
    });
    assert.equal(created.status, 201);
    const productId = (created.body as { id: string }).id;
    const variant = (created.body as { variants: Array<{ id: string; version: number }> }).variants[0];

    const other = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Other',
        handle: 'other-var',
        variants: [{ sku: 'ED-2', weight_grams: 1 }],
      },
    });
    const otherId = (other.body as { id: string }).id;

    const wrong = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${otherId}/variants/${variant.id}`,
      params: { id: otherId, variant_id: variant.id },
      query: {},
      headers: {},
      body: { weight_grams: 200 },
    });
    assert.equal(wrong.status, 404);

    const updated = await host.callRoute('catalog', {
      method: 'PUT',
      path: `/products/${productId}/variants/${variant.id}`,
      params: { id: productId, variant_id: variant.id },
      query: {},
      headers: {},
      body: { weight_grams: 250, height_mm: 200 },
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    const body = updated.body as { weight_grams: number; volumetric_weight_grams: number; version: number };
    assert.equal(body.weight_grams, 250);
    assert.equal(body.volumetric_weight_grams, Math.floor((100 * 100 * 200 + 4999) / 5000));

    const races = await Promise.all([
      host.callRoute('catalog', {
        method: 'PUT',
        path: `/products/${productId}/variants/${variant.id}`,
        params: { id: productId, variant_id: variant.id },
        query: {},
        headers: {},
        body: { weight_grams: 260 },
      }),
      host.callRoute('catalog', {
        method: 'PUT',
        path: `/products/${productId}/variants/${variant.id}`,
        params: { id: productId, variant_id: variant.id },
        query: {},
        headers: {},
        body: { weight_grams: 270 },
      }),
    ]);
    const codes = races.map((answer) =>
      answer.status === 200 ? 'ok' : ((answer.body as { error?: { code?: string } }).error?.code ?? 'other'),
    );
    assert.ok(codes.includes('ok'));
    assert.ok(codes.includes('version_conflict'));
  });
});

test('get_variants returns chargeable weight as the larger of actual and volumetric', async () => {
  await withCatalog(async (host) => {
    const heavy = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Heavy',
        handle: 'charge-heavy',
        status: 'published',
        variants: [
          { sku: 'CH-1', weight_grams: 300, length_mm: 300, width_mm: 300, height_mm: 300 },
          { sku: 'CH-2', weight_grams: 400 },
        ],
      },
    });
    assert.equal(heavy.status, 201);
    const ids = (heavy.body as { variants: Array<{ id: string }> }).variants.map((row) => row.id);
    const answer = (await host.callHandler('catalog', 'getVariants', { ids })) as {
      items: Array<{
        weight_grams: number;
        volumetric_weight_grams: number | null;
        chargeable_weight_grams: number;
        origin_country: unknown;
        customs_code: unknown;
      }>;
    };
    const volumetric = answer.items.find((item) => item.volumetric_weight_grams !== null);
    const plain = answer.items.find((item) => item.volumetric_weight_grams === null);
    assert.ok(volumetric);
    assert.ok(plain);
    assert.equal(volumetric.volumetric_weight_grams, 5400);
    assert.equal(volumetric.chargeable_weight_grams, 5400);
    assert.equal(plain.chargeable_weight_grams, plain.weight_grams);
    assert.ok('origin_country' in volumetric);
    assert.ok('customs_code' in volumetric);
  });
});
