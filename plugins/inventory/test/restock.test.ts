import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCATION = 'main';

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

type Movement = {
  variant_id: string;
  location_id: string;
  delta: number;
  reason: string;
  ref: string;
};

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

async function stock(
  host: Host,
  variantId: string,
  available: number,
  extras: { manage_inventory?: boolean; allow_backorder?: boolean } = {},
) {
  const answer = await host.callRoute('inventory', {
    method: 'PUT',
    path: '/levels',
    params: {},
    query: {},
    headers: {},
    body: {
      variant_id: variantId,
      location_id: LOCATION,
      available,
      manage_inventory: extras.manage_inventory ?? true,
      allow_backorder: extras.allow_backorder ?? false,
    },
  });
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
}

async function availableOf(host: Host, variantId: string): Promise<number> {
  const answer = await host.callRoute('inventory', {
    method: 'GET',
    path: '/levels',
    params: {},
    query: { variant_id: variantId },
    headers: {},
    body: null,
  });
  assert.equal(answer.status, 200);
  const items = (answer.body as { items: Array<{ available: number }> }).items;
  return items.reduce((sum, item) => sum + item.available, 0);
}

async function movementsOf(host: Host, variantId: string): Promise<Movement[]> {
  const answer = await host.callRoute('inventory', {
    method: 'GET',
    path: '/movements',
    params: {},
    query: { variant_id: variantId },
    headers: {},
    body: null,
  });
  assert.equal(answer.status, 200);
  return (answer.body as { items: Movement[] }).items;
}

async function changed(host: Host) {
  return (await host.emitted()).filter((event) => event.name === 'stock.changed');
}

test('restock adds units to a level, writes a movement row, and emits stock.changed', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 4);
    const beforeEmitted = (await changed(host)).length;

    const result = await host.callHandler('inventory', 'restock', {
      variant_id: 'v1',
      location_id: LOCATION,
      quantity: 3,
      ref: 'cancel:o1:l1',
      reason: 'cancel',
    });

    assert.deepEqual(result, { restocked: true, replayed: false });
    assert.equal(await availableOf(host, 'v1'), 7);

    const rows = (await movementsOf(host, 'v1')).filter((row) => row.ref === 'cancel:o1:l1');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].delta, 3);
    assert.equal(rows[0].reason, 'cancel');
    assert.equal(rows[0].ref, 'cancel:o1:l1');

    const events = await changed(host);
    assert.equal(events.length, beforeEmitted + 1);
    assert.deepEqual(events.at(-1)?.payload, { variant_id: 'v1', available: 7 });
  });
});

test('restock with the same ref replays without changing stock, movements, or events', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 4);
    const input = {
      variant_id: 'v1',
      location_id: LOCATION,
      quantity: 3,
      ref: 'cancel:o1:l1',
      reason: 'cancel',
    };

    const first = await host.callHandler('inventory', 'restock', input);
    assert.deepEqual(first, { restocked: true, replayed: false });
    const countAfterFirst = (await changed(host)).length;

    const second = await host.callHandler('inventory', 'restock', input);
    assert.deepEqual(second, { restocked: true, replayed: true });
    assert.equal(await availableOf(host, 'v1'), 7);

    const rows = (await movementsOf(host, 'v1')).filter((row) => row.ref === 'cancel:o1:l1');
    assert.equal(rows.length, 1);
    assert.equal((await changed(host)).length, countAfterFirst);
  });
});
