import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCATION = 'main';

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

async function stock(host: Host, variantId: string, available: number, locationId = LOCATION) {
  const answer = await host.callRoute('inventory', {
    method: 'PUT',
    path: '/levels',
    params: {},
    query: {},
    headers: {},
    body: {
      variant_id: variantId,
      location_id: locationId,
      available,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
}

async function setThreshold(host: Host, variantId: string, low_stock_threshold: number | null) {
  const answer = await host.callRoute('inventory', {
    method: 'PUT',
    path: '/thresholds',
    params: {},
    query: {},
    headers: {},
    body: { variant_id: variantId, low_stock_threshold },
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body;
}

async function lowEvents(host: Host) {
  return (await host.emitted()).filter((event) => event.name === 'stock.low');
}

async function hold(host: Host, attemptId: string, variantId: string, quantity: number) {
  return host.callHandler('inventory', 'reserve', {
    attempt_id: attemptId,
    lines: [{ variant_id: variantId, quantity }],
    hold_seconds: 60,
  });
}

describe('stock.low', () => {
  test('emits once when total crosses down, stays quiet while low, re-arms after recovery', async () => {
    await withHost(async (host) => {
      await stock(host, 'ls1', 8);
      await setThreshold(host, 'ls1', 5);
      assert.equal((await lowEvents(host)).length, 0);

      await hold(host, 'h1', 'ls1', 4);
      const first = await lowEvents(host);
      assert.equal(first.length, 1);
      assert.deepEqual(first[0].payload, { variant_id: 'ls1', available: 4, threshold: 5 });

      await hold(host, 'h2', 'ls1', 1);
      assert.equal((await lowEvents(host)).length, 1);

      await host.callHandler('inventory', 'release', { attempt_id: 'h1' });
      await host.callHandler('inventory', 'release', { attempt_id: 'h2' });
      assert.equal((await lowEvents(host)).length, 1);

      await hold(host, 'h3', 'ls1', 4);
      const again = await lowEvents(host);
      assert.equal(again.length, 2);
      assert.deepEqual(again[1].payload, { variant_id: 'ls1', available: 4, threshold: 5 });
    });
  });

  test('sums across locations and never emits without a threshold row', async () => {
    await withHost(async (host) => {
      await host.callRoute('inventory', {
        method: 'PUT',
        path: '/locations',
        params: {},
        query: {},
        headers: {},
        body: { name: 'east', priority: 1, active: true },
      });
      await stock(host, 'ls2', 3);
      await stock(host, 'ls2', 3, 'east');
      await setThreshold(host, 'ls2', 5);
      await hold(host, 'hx', 'ls2', 2);
      const events = await lowEvents(host);
      assert.equal(events.length, 1);
      assert.equal((events[0].payload as { available: number }).available, 4);

      await stock(host, 'ls-none', 1);
      await hold(host, 'hy', 'ls-none', 1);
      assert.equal(
        (await lowEvents(host)).filter((event) => (event.payload as { variant_id: string }).variant_id === 'ls-none')
          .length,
        0,
      );
    });
  });

  test('setting a threshold while already low is silent; clearing removes the row', async () => {
    await withHost(async (host) => {
      await stock(host, 'ls3', 2);
      await setThreshold(host, 'ls3', 5);
      assert.equal((await lowEvents(host)).length, 0);
      await hold(host, 'hz', 'ls3', 1);
      assert.equal((await lowEvents(host)).length, 0);
      await setThreshold(host, 'ls3', null);
      const listed = await host.callRoute('inventory', {
        method: 'GET',
        path: '/thresholds',
        params: {},
        query: { variant_id: 'ls3' },
        headers: {},
        body: null,
      });
      assert.equal(listed.status, 200);
      assert.equal((listed.body as { items: unknown[] }).items.length, 0);
    });
  });

  test('concurrent holds that cross the threshold emit exactly one stock.low', async () => {
    await withHost(async (host) => {
      await stock(host, 'ls4', 8);
      await setThreshold(host, 'ls4', 5);
      const results = await Promise.allSettled([
        hold(host, 'c1', 'ls4', 2),
        hold(host, 'c2', 'ls4', 2),
        hold(host, 'c3', 'ls4', 2),
      ]);
      assert.ok(results.every((result) => result.status === 'fulfilled'));
      assert.equal((await lowEvents(host)).length, 1);
    });
  });

  test('restock above the threshold re-arms a later crossing', async () => {
    await withHost(async (host) => {
      await stock(host, 'ls5', 8);
      await setThreshold(host, 'ls5', 5);
      await hold(host, 'r1', 'ls5', 4);
      assert.equal((await lowEvents(host)).length, 1);
      await host.callHandler('inventory', 'commit', { attempt_id: 'r1' });
      await host.callHandler('inventory', 'restock', {
        variant_id: 'ls5',
        location_id: 'main',
        quantity: 10,
        ref: 'test:1',
        reason: 'restock',
      });
      await hold(host, 'r2', 'ls5', 10);
      assert.equal((await lowEvents(host)).length, 2);
    });
  });
});

describe('PUT /thresholds', () => {
  test('rejects a negative, fractional or non-numeric threshold and an unknown field', async () => {
    await withHost(async (host) => {
      for (const body of [
        { variant_id: 'bad', low_stock_threshold: -1 },
        { variant_id: 'bad', low_stock_threshold: 1.5 },
        { variant_id: 'bad', low_stock_threshold: '5' },
        { variant_id: 'bad', low_stock_threshold: 1, extra: true },
      ]) {
        const answer = await host.callRoute('inventory', {
          method: 'PUT',
          path: '/thresholds',
          params: {},
          query: {},
          headers: {},
          body,
        });
        assert.equal(answer.status, 400, JSON.stringify(answer.body));
        assert.equal((answer.body as { error?: { code?: string } }).error?.code, 'bad_input');
      }
    });
  });
});
