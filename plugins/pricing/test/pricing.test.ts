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

test('priceLines returns unit prices from the price table as digit strings', async () => {
  await withHost(async (host) => {
    const written = await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: 'var-1', currency: 'USD', amount: '1299' },
    });
    assert.ok(written.status === 200 || written.status === 201);

    const priced = (await host.callHandler('pricing', 'priceLines', {
      currency: 'USD',
      lines: [
        { variant_id: 'var-1', quantity: 2 },
        { variant_id: 'var-1', quantity: 1 },
      ],
    })) as {
      lines: Array<{ variant_id: string; quantity: number; unit_price: string; includes_tax: boolean }>;
    };

    assert.equal(priced.lines.length, 2);
    assert.equal(priced.lines[0].variant_id, 'var-1');
    assert.equal(priced.lines[0].unit_price, '1299');
    assert.equal(priced.lines[0].quantity, 2);
    assert.equal(priced.lines[0].includes_tax, false);
    assert.equal(priced.lines[1].unit_price, '1299');
  });
});

test('PUT /prices accepts includes_tax and priceLines returns it', async () => {
  await withHost(async (host) => {
    const written = await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: 'var-2', currency: 'USD', amount: '1000', includes_tax: true },
    });
    assert.ok(written.status === 200 || written.status === 201);
    assert.equal((written.body as { includes_tax?: boolean }).includes_tax, true);

    const priced = (await host.callHandler('pricing', 'priceLines', {
      currency: 'USD',
      lines: [{ variant_id: 'var-2', quantity: 1 }],
    })) as { lines: Array<{ includes_tax: boolean; unit_price: string }> };
    assert.equal(priced.lines[0].includes_tax, true);
    assert.equal(priced.lines[0].unit_price, '1000');
  });
});

test('PUT /prices refuses a non-boolean includes_tax with bad_input', async () => {
  await withHost(async (host) => {
    const answer = await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: 'var-3', currency: 'USD', amount: '1000', includes_tax: 'yes' },
    });
    assert.equal((answer.body as { error?: { code?: string } }).error?.code, 'bad_input');
  });
});

test('priceLines fails not_found naming a variant with no price in that currency', async () => {
  await withHost(async (host) => {
    await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: 'var-1', currency: 'USD', amount: '500' },
    });

    await assert.rejects(
      () =>
        host.callHandler('pricing', 'priceLines', {
          currency: 'EUR',
          lines: [{ variant_id: 'var-1', quantity: 1 }],
        }),
      (error: { code?: string; details?: { variant_id?: string } }) =>
        error.code === 'not_found' && error.details?.variant_id === 'var-1',
    );
  });
});

test('PUT /prices refuses a JSON number amount with bad_input', async () => {
  await withHost(async (host) => {
    const answer = await host.callRoute('pricing', {
      method: 'PUT',
      path: '/prices',
      params: {},
      query: {},
      headers: {},
      body: { variant_id: 'var-1', currency: 'USD', amount: 1299 },
    });
    assert.equal((answer.body as { error?: { code?: string } }).error?.code, 'bad_input');
  });
});
