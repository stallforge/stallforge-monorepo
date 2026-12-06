import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { type Level, type Location, planHold } from '../src/allocate.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const location = (name: string, priority: number, active = true): Location => ({ name, priority, active });
const level = (variant: string, loc: string, available: number, extra: Partial<Level> = {}): Level => ({
  id: `${variant}@${loc}`,
  variant_id: variant,
  location_id: loc,
  available,
  manage_inventory: true,
  allow_backorder: false,
  ...extra,
});

describe('planHold', () => {
  const places = [location('overflow', 5), location('main', 0), location('far', 9)];

  test('the first location in priority order that covers the line wins, whatever the input order', () => {
    const levels = [level('v1', 'overflow', 10), level('v1', 'main', 10), level('v1', 'far', 10)];
    const plan = planHold([{ variant_id: 'v1', quantity: 3 }], places, levels);
    assert.ok(plan.ok);
    assert.deepEqual(
      plan.picks.map((pick) => [pick.location_id, pick.backorder]),
      [['main', false]],
    );
  });

  test('when the first location is short the second covers the line', () => {
    const levels = [level('v1', 'main', 2), level('v1', 'overflow', 4)];
    const plan = planHold([{ variant_id: 'v1', quantity: 3 }], places, levels);
    assert.ok(plan.ok);
    assert.equal(plan.picks[0]?.location_id, 'overflow');
  });

  test('a line is never split across locations', () => {
    const levels = [level('v1', 'main', 3), level('v1', 'overflow', 3)];
    const plan = planHold([{ variant_id: 'v1', quantity: 5 }], places, levels);
    assert.deepEqual(plan, { ok: false, variant_id: 'v1' });
  });

  test('backorder takes the first location that allows it only when nothing has enough stock', () => {
    const levels = [
      level('v1', 'main', 0),
      level('v1', 'overflow', 0, { allow_backorder: true }),
      level('v1', 'far', 0, { allow_backorder: true }),
    ];
    const short = planHold([{ variant_id: 'v1', quantity: 2 }], places, levels);
    assert.ok(short.ok);
    assert.deepEqual(
      short.picks.map((pick) => [pick.location_id, pick.backorder]),
      [['overflow', true]],
    );
    const stocked = planHold([{ variant_id: 'v1', quantity: 2 }], places, [
      level('v1', 'main', 5, { allow_backorder: true }),
    ]);
    assert.ok(stocked.ok);
    assert.equal(stocked.picks[0]?.backorder, false);
  });

  test('a variant that does not manage inventory is skipped, and one with no level cannot be covered', () => {
    const skipped = planHold([{ variant_id: 'v1', quantity: 9 }], places, [
      level('v1', 'main', 0, { manage_inventory: false }),
    ]);
    assert.deepEqual(skipped, { ok: true, picks: [] });
    assert.deepEqual(planHold([{ variant_id: 'ghost', quantity: 1 }], places, []), {
      ok: false,
      variant_id: 'ghost',
    });
  });

  test('inactive locations are never used', () => {
    const inactive = [location('main', 0, false), location('overflow', 1)];
    const levels = [level('v1', 'main', 10), level('v1', 'overflow', 10)];
    const plan = planHold([{ variant_id: 'v1', quantity: 1 }], inactive, levels);
    assert.ok(plan.ok);
    assert.equal(plan.picks[0]?.location_id, 'overflow');
  });

  test('duplicate lines merge and picks follow variant-id order', () => {
    const levels = [level('b', 'main', 10), level('a', 'main', 10)];
    const plan = planHold(
      [
        { variant_id: 'b', quantity: 1 },
        { variant_id: 'a', quantity: 2 },
        { variant_id: 'a', quantity: 3 },
      ],
      [location('main', 0)],
      levels,
    );
    assert.ok(plan.ok);
    assert.deepEqual(
      plan.picks.map((pick) => [pick.variant_id, pick.quantity]),
      [
        ['a', 5],
        ['b', 1],
      ],
    );
  });
});

function record(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), 'expected an object');
  return Object.fromEntries(Object.entries(value));
}

function list(value: unknown): Record<string, unknown>[] {
  assert.ok(Array.isArray(value), 'expected a list');
  return value.map(record);
}

async function failure(run: () => Promise<unknown>): Promise<{ code: unknown; details: unknown }> {
  try {
    await run();
  } catch (error) {
    const found = record(error);
    return { code: found.code, details: found.details };
  }
  throw new Error('expected the call to fail');
}

async function withHost(run: (host: Host) => Promise<void>): Promise<void> {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const route = (host: Host, method: string, path: string, body: unknown = null, query: Record<string, string> = {}) =>
  host.callRoute('inventory', { method, path, params: {}, query, headers: {}, body });

async function stock(
  host: Host,
  variant: string,
  locationId: string,
  available: number,
  extra: Record<string, unknown> = {},
) {
  const answer = await route(host, 'PUT', '/levels', {
    variant_id: variant,
    location_id: locationId,
    available,
    ...extra,
  });
  assert.ok(answer.status < 300, JSON.stringify(answer.body));
}

async function availableOf(host: Host, variant: string): Promise<Record<string, number>> {
  const answer = await route(host, 'GET', '/levels', null, { variant_id: variant });
  const found: Record<string, number> = {};
  for (const item of list(record(answer.body).items)) {
    found[String(item.location_id)] = Number(item.available);
  }
  return found;
}

async function movementsOf(host: Host, variant: string) {
  const answer = await route(host, 'GET', '/movements', null, { variant_id: variant });
  return list(record(answer.body).items);
}

const reserve = (host: Host, input: Record<string, unknown>) => host.callHandler('inventory', 'reserve', input);

describe('reserve, release and commit', () => {
  test('a hold lands at the second location when the first is short and writes one ledger row', async () => {
    await withHost(async (host) => {
      await route(host, 'PUT', '/locations', { name: 'overflow', priority: 1, active: true });
      await stock(host, 'v1', 'main', 1);
      await stock(host, 'v1', 'overflow', 5);
      const hold = record(await reserve(host, { attempt_id: 'a1', lines: [{ variant_id: 'v1', quantity: 3 }] }));
      assert.equal(hold.state, 'held');
      assert.deepEqual(
        list(hold.lines).map((line) => [line.location_id, line.quantity, line.backorder]),
        [['overflow', 3, false]],
      );
      assert.deepEqual(await availableOf(host, 'v1'), { main: 1, overflow: 2 });
      const reserved = (await movementsOf(host, 'v1')).filter((row) => row.reason === 'reserve');
      assert.deepEqual(
        reserved.map((row) => [row.location_id, row.delta, row.ref]),
        [['overflow', -3, 'a1']],
      );
    });
  });

  test('a short line changes nothing and names the variant', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 5);
      await stock(host, 'v2', 'main', 1);
      const before = [(await movementsOf(host, 'v1')).length, (await movementsOf(host, 'v2')).length];
      const error = await failure(() =>
        reserve(host, {
          attempt_id: 'a1',
          lines: [
            { variant_id: 'v1', quantity: 2 },
            { variant_id: 'v2', quantity: 2 },
          ],
        }),
      );
      assert.equal(error.code, 'conflict');
      assert.deepEqual(error.details, { variant_id: 'v2' });
      assert.deepEqual(await availableOf(host, 'v1'), { main: 5 });
      assert.deepEqual(await availableOf(host, 'v2'), { main: 1 });
      assert.deepEqual([(await movementsOf(host, 'v1')).length, (await movementsOf(host, 'v2')).length], before);
    });
  });

  test('backorder goes below zero and marks the reservation; an unmanaged variant is never held', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 1, { allow_backorder: true });
      await stock(host, 'v2', 'main', 0, { manage_inventory: false });
      const hold = record(
        await reserve(host, {
          attempt_id: 'a1',
          lines: [
            { variant_id: 'v1', quantity: 4 },
            { variant_id: 'v2', quantity: 9 },
          ],
        }),
      );
      assert.deepEqual(
        list(hold.lines).map((line) => [line.variant_id, line.backorder]),
        [['v1', true]],
      );
      assert.deepEqual(await availableOf(host, 'v1'), { main: -3 });
      assert.deepEqual(await availableOf(host, 'v2'), { main: 0 });
    });
  });

  test('release twice restores stock once and returns the same result', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 5);
      await reserve(host, { attempt_id: 'a1', lines: [{ variant_id: 'v1', quantity: 2 }] });
      const first = await host.callHandler('inventory', 'release', { attempt_id: 'a1' });
      const second = await host.callHandler('inventory', 'release', { attempt_id: 'a1' });
      assert.deepEqual(second, first);
      assert.equal(record(first).state, 'released');
      assert.deepEqual(await availableOf(host, 'v1'), { main: 5 });
      assert.equal((await movementsOf(host, 'v1')).filter((row) => row.reason === 'release').length, 1);
    });
  });

  test('commit twice leaves stock alone, writes one commit movement and returns the same result', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 5);
      await reserve(host, { attempt_id: 'a1', lines: [{ variant_id: 'v1', quantity: 2 }] });
      const first = await host.callHandler('inventory', 'commit', { attempt_id: 'a1' });
      const second = await host.callHandler('inventory', 'commit', { attempt_id: 'a1' });
      assert.deepEqual(second, first);
      assert.equal(record(first).state, 'committed');
      assert.deepEqual(await availableOf(host, 'v1'), { main: 3 });
      assert.deepEqual(
        (await movementsOf(host, 'v1')).filter((row) => row.reason === 'commit').map((row) => row.delta),
        [0],
      );
    });
  });

  test('a released hold cannot be committed', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 5);
      await reserve(host, { attempt_id: 'a1', lines: [{ variant_id: 'v1', quantity: 2 }] });
      await host.callHandler('inventory', 'release', { attempt_id: 'a1' });
      const error = await failure(() => host.callHandler('inventory', 'commit', { attempt_id: 'a1' }));
      assert.equal(error.code, 'conflict');
      assert.deepEqual(error.details, { attempt_id: 'a1', reason: 'hold_released' });
    });
  });

  test('the same attempt id returns the stored hold and holds nothing twice', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 5);
      const input = { attempt_id: 'a1', lines: [{ variant_id: 'v1', quantity: 2 }] };
      const first = await reserve(host, input);
      const second = await reserve(host, input);
      assert.deepEqual(second, first);
      assert.deepEqual(await availableOf(host, 'v1'), { main: 3 });
    });
  });

  test('hold length follows the kind setting and a service override wins', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 9);
      const now = '2026-06-15T12:00:00.000Z';
      const seconds = async (input: Record<string, unknown>) => {
        const hold = record(await reserve(host, { lines: [{ variant_id: 'v1', quantity: 1 }], now, ...input }));
        return (Date.parse(String(hold.expires_at)) - Date.parse(now)) / 1000;
      };
      assert.equal(await seconds({ attempt_id: 'd1' }), 900);
      assert.equal(await seconds({ attempt_id: 'd2', kind: 'pending' }), 259200);
      await host.setSetting('inventory', 'hold_checkout_seconds', 60);
      assert.equal(await seconds({ attempt_id: 'd3' }), 60);
      assert.equal(await seconds({ attempt_id: 'd4', hold_seconds: 5 }), 5);
    });
  });

  test('concurrent holds for the last units never oversell', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 3);
      const outcomes = await Promise.allSettled(
        Array.from({ length: 8 }, (_, index) =>
          reserve(host, { attempt_id: `race-${index}`, lines: [{ variant_id: 'v1', quantity: 1 }] }),
        ),
      );
      const won = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const lost = outcomes.filter((outcome) => outcome.status === 'rejected');
      assert.equal(won.length, 3);
      assert.equal(lost.length, 5);
      for (const outcome of lost) assert.equal(record(outcome.reason).code, 'conflict');
      assert.deepEqual(await availableOf(host, 'v1'), { main: 0 });
      const ledger = (await movementsOf(host, 'v1')).reduce((sum, row) => sum + Number(row.delta), 0);
      assert.equal(ledger, 0);
    });
  });
});

describe('PUT /levels', () => {
  test('writes the difference as an adjustment and one set movement', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 'main', 10);
      await stock(host, 'v1', 'main', 4);
      await stock(host, 'v1', 'main', 4);
      assert.deepEqual(await availableOf(host, 'v1'), { main: 4 });
      const sets = (await movementsOf(host, 'v1')).filter((row) => row.reason === 'set');
      assert.deepEqual(
        sets.map((row) => row.delta).sort((a, b) => Number(a) - Number(b)),
        [-6, 10],
      );
    });
  });

  test('refuses an unknown location', async () => {
    await withHost(async (host) => {
      const answer = await route(host, 'PUT', '/levels', {
        variant_id: 'v1',
        location_id: 'nowhere',
        available: 1,
      });
      assert.equal(answer.status, 404);
    });
  });

  test('activation seeds one main location and a second activation adds no duplicate', async () => {
    await withHost(async (host) => {
      await host.unload('inventory');
      assert.equal((await host.load(dir)).state, 'active');
      const answer = await route(host, 'GET', '/locations');
      assert.deepEqual(
        list(record(answer.body).items).map((row) => row.name),
        ['main'],
      );
    });
  });
});
