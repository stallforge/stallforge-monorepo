import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { lengthDisplay, weightDisplay } from '../src/units.ts';

const catalogDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pricingDir = path.resolve(catalogDir, '../pricing');

test('weightDisplay and lengthDisplay convert metric and imperial values', () => {
  assert.deepEqual(weightDisplay(250, 'metric'), { value: 250, unit: 'g' });
  assert.deepEqual(weightDisplay(250, 'imperial'), { value: 8.82, unit: 'oz' });
  assert.deepEqual(lengthDisplay(254, 'imperial'), { value: 10, unit: 'in' });
  assert.deepEqual(lengthDisplay(254, 'metric'), { value: 25.4, unit: 'cm' });
});

test('store product view carries unit_system and display fields without changing stored units', async () => {
  const host = await createTestkitAdapter().create();
  try {
    assert.equal((await host.load(pricingDir)).state, 'active');
    assert.equal((await host.load(catalogDir)).state, 'active');
    const created = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Units Mug',
        handle: 'units-mug',
        status: 'published',
        variants: [{ sku: 'UN-1', weight_grams: 250, length_mm: 254, width_mm: null, height_mm: null }],
      },
    });
    assert.equal(created.status, 201);
    const id = (created.body as { id: string }).id;
    const metric = await host.callRoute('catalog', {
      method: 'GET',
      path: `/store/products/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(metric.status, 200);
    const metricBody = metric.body as {
      unit_system: string;
      variants: Array<{
        weight_display: { value: number; unit: string };
        dimensions_display: { unit: string; length: number | null; width: number | null; height: number | null } | null;
      }>;
    };
    assert.equal(metricBody.unit_system, 'metric');
    assert.deepEqual(metricBody.variants[0].weight_display, { value: 250, unit: 'g' });
    assert.equal(metricBody.variants[0].dimensions_display?.unit, 'cm');
    assert.equal(metricBody.variants[0].dimensions_display?.length, 25.4);

    host.setSetting('catalog', 'unit_system', 'imperial');
    const imperial = await host.callRoute('catalog', {
      method: 'GET',
      path: `/store/products/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(imperial.status, 200);
    const imperialBody = imperial.body as typeof metricBody;
    assert.equal(imperialBody.unit_system, 'imperial');
    assert.deepEqual(imperialBody.variants[0].weight_display, { value: 8.82, unit: 'oz' });
    assert.equal(imperialBody.variants[0].dimensions_display?.unit, 'in');
    assert.equal(imperialBody.variants[0].dimensions_display?.length, 10);

    const staff = await host.callRoute('catalog', {
      method: 'GET',
      path: `/products/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: null,
    });
    const variant = (staff.body as { variants: Array<{ weight_grams: number; length_mm: number }> }).variants[0];
    assert.equal(variant.weight_grams, 250);
    assert.equal(variant.length_mm, 254);

    const bare = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Bare',
        handle: 'units-bare',
        status: 'published',
        variants: [{ sku: 'UN-2', weight_grams: 10 }],
      },
    });
    const bareId = (bare.body as { id: string }).id;
    const bareView = await host.callRoute('catalog', {
      method: 'GET',
      path: `/store/products/${bareId}`,
      params: { id: bareId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(
      (bareView.body as { variants: Array<{ dimensions_display: unknown }> }).variants[0].dimensions_display,
      null,
    );
  } finally {
    await host.close();
  }
});
