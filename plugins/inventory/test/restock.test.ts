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

test('ten concurrent calls with the same ref raise stock once and write one movement row', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 10);
    const beforeEmitted = (await changed(host)).length;

    const answers = await Promise.all(
      Array.from({ length: 10 }, () =>
        host.callHandler('inventory', 'restock', {
          variant_id: 'v1',
          location_id: LOCATION,
          quantity: 4,
          ref: 'cancel:o-race:l1',
          reason: 'cancel',
        }),
      ),
    );

    const typed = answers as Array<{ restocked: boolean; replayed: boolean }>;
    assert.equal(typed.filter((item) => item.restocked && !item.replayed).length, 1);
    assert.equal(typed.filter((item) => item.restocked && item.replayed).length, 9);
    assert.equal(await availableOf(host, 'v1'), 14);

    const rows = (await movementsOf(host, 'v1')).filter((row) => row.ref === 'cancel:o-race:l1');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].delta, 4);
    assert.equal((await changed(host)).length, beforeEmitted + 1);
  });
});

test('ten concurrent calls with ten different refs raise stock ten times', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 2);

    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        host.callHandler('inventory', 'restock', {
          variant_id: 'v1',
          location_id: LOCATION,
          quantity: 3,
          ref: `return:r-many:${index}`,
          reason: 'return',
        }),
      ),
    );

    const typed = answers as Array<{ restocked: boolean; replayed: boolean }>;
    assert.equal(typed.filter((item) => item.restocked && !item.replayed).length, 10);
    assert.equal(await availableOf(host, 'v1'), 32);

    const rows = (await movementsOf(host, 'v1')).filter((row) => row.ref.startsWith('return:r-many:'));
    assert.equal(rows.length, 10);
  });
});

test('a level with manage_inventory false returns not_managed and writes no ref, movement, or level change', async () => {
  await withHost(async (host) => {
    await stock(host, 'v2', 5, { manage_inventory: false });
    const beforeEmitted = (await changed(host)).length;
    const beforeMovements = (await movementsOf(host, 'v2')).length;

    const answer = await host.callHandler('inventory', 'restock', {
      variant_id: 'v2',
      location_id: LOCATION,
      quantity: 3,
      ref: 'return:r-unmanaged:1',
      reason: 'return',
    });

    assert.deepEqual(answer, { restocked: false, replayed: false, reason: 'not_managed' });
    assert.equal(await availableOf(host, 'v2'), 5);
    assert.equal((await movementsOf(host, 'v2')).length, beforeMovements);
    assert.equal((await changed(host)).length, beforeEmitted);

    await stock(host, 'v2', 5, { manage_inventory: true });
    const afterManaged = await host.callHandler('inventory', 'restock', {
      variant_id: 'v2',
      location_id: LOCATION,
      quantity: 3,
      ref: 'return:r-unmanaged:1',
      reason: 'return',
    });
    assert.deepEqual(afterManaged, { restocked: true, replayed: false });
    assert.equal(await availableOf(host, 'v2'), 8);
  });
});

test('unknown location or missing variant level fails with not_found and changes nothing', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 6);
    const beforeEmitted = (await changed(host)).length;
    const beforeMovements = (await movementsOf(host, 'v1')).length;

    await assert.rejects(
      host.callHandler('inventory', 'restock', {
        variant_id: 'v1',
        location_id: 'missing-location',
        quantity: 2,
        ref: 'restock:missing-loc:1',
        reason: 'restock',
      }),
      (error) => (error as { code?: string }).code === 'not_found',
    );

    await assert.rejects(
      host.callHandler('inventory', 'restock', {
        variant_id: 'missing-variant',
        location_id: LOCATION,
        quantity: 2,
        ref: 'restock:missing-var:1',
        reason: 'restock',
      }),
      (error) => (error as { code?: string }).code === 'not_found',
    );

    assert.equal(await availableOf(host, 'v1'), 6);
    assert.equal((await movementsOf(host, 'v1')).length, beforeMovements);
    assert.equal((await movementsOf(host, 'missing-variant')).length, 0);
    assert.equal((await changed(host)).length, beforeEmitted);
  });
});

test('bad inputs fail with bad_input and change nothing', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 6);
    const beforeEmitted = (await changed(host)).length;
    const beforeMovements = (await movementsOf(host, 'v1')).length;

    const badCases: Array<Record<string, unknown>> = [
      { variant_id: 'v1', location_id: LOCATION, quantity: 0, ref: 'bad:qty:0', reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: -1, ref: 'bad:qty:-1', reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: 1.5, ref: 'bad:qty:float', reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: '3', ref: 'bad:qty:str', reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: 1_000_000_001, ref: 'bad:qty:big', reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: 1, ref: '', reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: 1, ref: '   ', reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: 1, ref: 'r'.repeat(201), reason: 'restock' },
      { variant_id: 'v1', location_id: LOCATION, quantity: 1, ref: 'bad:reason', reason: 'other' },
      { variant_id: 'v1', location_id: LOCATION, quantity: 1, ref: 'bad:extra', reason: 'restock', extra: true },
    ];

    for (const payload of badCases) {
      await assert.rejects(
        host.callHandler('inventory', 'restock', payload),
        (error) => (error as { code?: string }).code === 'bad_input',
      );
    }

    assert.equal(await availableOf(host, 'v1'), 6);
    assert.equal((await movementsOf(host, 'v1')).length, beforeMovements);
    assert.equal((await changed(host)).length, beforeEmitted);
  });
});

test('omitting reason defaults the movement row reason to return', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 5);

    const answer = await host.callHandler('inventory', 'restock', {
      variant_id: 'v1',
      location_id: LOCATION,
      quantity: 2,
      ref: 'return:default-reason:1',
    });

    assert.deepEqual(answer, { restocked: true, replayed: false });
    assert.equal(await availableOf(host, 'v1'), 7);

    const rows = (await movementsOf(host, 'v1')).filter((row) => row.ref === 'return:default-reason:1');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].reason, 'return');
  });
});

test('a refused call never consumes the ref, so a later valid call with that ref succeeds', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 5);

    await assert.rejects(
      host.callHandler('inventory', 'restock', {
        variant_id: 'v1',
        location_id: LOCATION,
        quantity: 0,
        ref: 'cancel:retry:bad-qty',
        reason: 'cancel',
      }),
      (error) => (error as { code?: string }).code === 'bad_input',
    );

    const afterBad = await host.callHandler('inventory', 'restock', {
      variant_id: 'v1',
      location_id: LOCATION,
      quantity: 2,
      ref: 'cancel:retry:bad-qty',
      reason: 'cancel',
    });
    assert.deepEqual(afterBad, { restocked: true, replayed: false });

    await assert.rejects(
      host.callHandler('inventory', 'restock', {
        variant_id: 'v1',
        location_id: 'missing-location',
        quantity: 3,
        ref: 'restock:retry:missing-loc',
        reason: 'restock',
      }),
      (error) => (error as { code?: string }).code === 'not_found',
    );

    const afterMissing = await host.callHandler('inventory', 'restock', {
      variant_id: 'v1',
      location_id: LOCATION,
      quantity: 3,
      ref: 'restock:retry:missing-loc',
      reason: 'restock',
    });
    assert.deepEqual(afterMissing, { restocked: true, replayed: false });
    assert.equal(await availableOf(host, 'v1'), 10);
    const rows = (await movementsOf(host, 'v1')).filter((row) => row.ref === 'restock:retry:missing-loc');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].reason, 'restock');
  });
});
