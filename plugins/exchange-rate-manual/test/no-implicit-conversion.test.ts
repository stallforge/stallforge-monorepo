import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a stored exchange rate does not make pricing invent a missing currency price', async () => {
  const host = await createTestkitAdapter().create();
  try {
    const rates = await host.load(path.resolve(dir));
    assert.equal(rates.state, 'active', rates.errors.join('; '));
    const pricing = await host.load(path.resolve(dir, '..', 'pricing'));
    assert.equal(pricing.state, 'active', pricing.errors.join('; '));

    await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: 'var-a', currency: 'USD', amount: '1000' },
    });
    await host.callRoute('exchange-rate-manual', {
      method: 'PUT',
      path: '/rates',
      params: {},
      query: {},
      headers: {},
      body: { base: 'USD', quote: 'EUR', rate: '0.92' },
    });
    await assert.rejects(
      () =>
        host.callHandler('pricing', 'priceLines', { currency: 'EUR', lines: [{ variant_id: 'var-a', quantity: 1 }] }),
      (error: { code?: string; details?: { variant_id?: string } }) =>
        error.code === 'not_found' && error.details?.variant_id === 'var-a',
    );
    const usd = (await host.callHandler('pricing', 'priceLines', {
      currency: 'USD',
      lines: [{ variant_id: 'var-a', quantity: 1 }],
    })) as { lines: Array<{ unit_price: string }> };
    assert.equal(usd.lines[0]?.unit_price, '1000');
  } finally {
    await host.close();
  }
});

test('exchange-rate-manual source makes no cross-plugin or slot call', () => {
  const source = fs
    .readFileSync(path.join(dir, 'src', 'index.ts'), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');
  assert.equal(source.includes('plugins.call'), false);
  assert.equal(source.includes('slots.call'), false);
  assert.equal(source.includes('events.on'), false);
});
