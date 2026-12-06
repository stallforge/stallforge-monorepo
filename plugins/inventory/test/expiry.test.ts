import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const T0 = '2026-06-15T12:00:00.000Z';
const AFTER_CHECKOUT_HOLD = '2026-06-15T12:15:01.000Z';
const BEFORE_EXPIRY = '2026-06-15T12:10:00.000Z';

function record(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), 'expected an object');
  return Object.fromEntries(Object.entries(value));
}

function list(value: unknown): Record<string, unknown>[] {
  assert.ok(Array.isArray(value), 'expected a list');
  return value.map(record);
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

async function stock(host: Host, variant: string, available: number) {
  const answer = await route(host, 'PUT', '/levels', { variant_id: variant, location_id: 'main', available });
  assert.ok(answer.status < 300);
}

async function availableOf(host: Host, variant: string): Promise<number> {
  const answer = await route(host, 'GET', '/levels', null, { variant_id: variant });
  return list(record(answer.body).items).reduce((sum, item) => sum + Number(item.available), 0);
}

async function movementReasons(host: Host, variant: string): Promise<string[]> {
  const answer = await route(host, 'GET', '/movements', null, { variant_id: variant });
  return list(record(answer.body).items).map((row) => String(row.reason));
}

const hold = (host: Host, attempt: string, variant: string, quantity: number, now = T0) =>
  host.callHandler('inventory', 'reserve', {
    attempt_id: attempt,
    lines: [{ variant_id: variant, quantity }],
    now,
  });

const expire = (host: Host, now: string, extra: Record<string, unknown> = {}) =>
  host.callHandler('inventory', 'sweepExpired', { now, ...extra });

type HostWithJobs = Host & { runJob: (plugin: string, id: string) => Promise<unknown> };

const stockChanged = async (host: Host) => (await host.emitted()).filter((event) => event.name === 'stock.changed');

describe('hold expiry', () => {
  test('an expired hold returns its stock once even when the sweep runs twice', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 5);
      await hold(host, 'a1', 'v1', 2);
      assert.equal(await availableOf(host, 'v1'), 3);
      assert.equal(record(await expire(host, BEFORE_EXPIRY)).released, 0);
      assert.equal(await availableOf(host, 'v1'), 3);
      assert.equal(record(await expire(host, AFTER_CHECKOUT_HOLD)).released, 1);
      assert.equal(record(await expire(host, AFTER_CHECKOUT_HOLD)).released, 0);
      assert.equal(await availableOf(host, 'v1'), 5);
      assert.equal((await movementReasons(host, 'v1')).filter((reason) => reason === 'release').length, 1);
    });
  });

  test('a committed hold is untouched by the sweep', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 5);
      await hold(host, 'a1', 'v1', 2);
      await host.callHandler('inventory', 'commit', { attempt_id: 'a1' });
      assert.equal(record(await expire(host, AFTER_CHECKOUT_HOLD)).released, 0);
      assert.equal(await availableOf(host, 'v1'), 3);
      assert.equal((await movementReasons(host, 'v1')).includes('release'), false);
    });
  });

  test('a sweep racing a commit ends consistent', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 5);
      await hold(host, 'a1', 'v1', 2);
      const [swept, committed] = await Promise.allSettled([
        expire(host, AFTER_CHECKOUT_HOLD),
        host.callHandler('inventory', 'commit', { attempt_id: 'a1' }),
      ]);
      assert.equal(swept.status, 'fulfilled');
      const reasons = await movementReasons(host, 'v1');
      if (committed.status === 'fulfilled') {
        assert.equal(await availableOf(host, 'v1'), 3);
        assert.equal(reasons.includes('release'), false);
      } else {
        assert.equal(record(committed.reason).code, 'conflict');
        assert.equal(await availableOf(host, 'v1'), 5);
        assert.equal(reasons.filter((reason) => reason === 'release').length, 1);
        assert.equal(reasons.includes('commit'), false);
      }
    });
  });

  test('the job handler takes its time from the clock, never from input', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 5);
      await hold(host, 'old', 'v1', 1, '2020-01-01T00:00:00.000Z');
      await hold(host, 'fresh', 'v1', 1, new Date().toISOString());
      const result = record(await (host as HostWithJobs).runJob('inventory', 'expire-holds'));
      assert.equal(result.released, 1);
      assert.equal(await availableOf(host, 'v1'), 4);
      const direct = record(await host.callHandler('inventory', 'expireHoldsJob', { now: '2999-01-01T00:00:00.000Z' }));
      assert.equal(direct.released, 0);
    });
  });

  test('one run is bounded by its limit and the next run takes the rest', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 10);
      for (const attempt of ['a1', 'a2', 'a3']) await hold(host, attempt, 'v1', 1);
      assert.equal(record(await expire(host, AFTER_CHECKOUT_HOLD, { limit: 2 })).released, 2);
      assert.equal(record(await expire(host, AFTER_CHECKOUT_HOLD, { limit: 2 })).released, 1);
      assert.equal(await availableOf(host, 'v1'), 10);
    });
  });
});

describe('stock.changed', () => {
  test('is emitted once per variant per operation with the new total across locations', async () => {
    await withHost(async (host) => {
      await route(host, 'PUT', '/locations', { name: 'overflow', priority: 1, active: true });
      await stock(host, 'v1', 5);
      await route(host, 'PUT', '/levels', { variant_id: 'v1', location_id: 'overflow', available: 4 });
      await stock(host, 'v2', 2);
      const setup = (await stockChanged(host)).length;
      assert.equal(setup, 3);

      await host.callHandler('inventory', 'reserve', {
        attempt_id: 'a1',
        now: T0,
        lines: [
          { variant_id: 'v1', quantity: 2 },
          { variant_id: 'v2', quantity: 1 },
        ],
      });
      const afterReserve = (await stockChanged(host)).slice(setup);
      assert.deepEqual(
        afterReserve.map((event) => event.payload),
        [
          { variant_id: 'v1', available: 7 },
          { variant_id: 'v2', available: 1 },
        ],
      );

      await expire(host, AFTER_CHECKOUT_HOLD);
      const afterSweep = (await stockChanged(host)).slice(setup + 2);
      assert.deepEqual(
        afterSweep.map((event) => event.payload),
        [
          { variant_id: 'v1', available: 9 },
          { variant_id: 'v2', available: 2 },
        ],
      );
    });
  });

  test('a failed hold emits nothing', async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', 1);
      const before = (await stockChanged(host)).length;
      await assert.rejects(() => hold(host, 'a1', 'v1', 5));
      assert.equal((await stockChanged(host)).length, before);
    });
  });
});
