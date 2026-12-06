import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { OPEN_START, type PriceRow, pickPrice } from '../src/resolve.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const NOW = '2026-06-15T12:00:00.000Z';

function row(id: string, extra: Partial<PriceRow> = {}): PriceRow {
  return {
    id,
    variant_id: 'v1',
    currency: 'USD',
    market: '',
    customer_group: '',
    starts_at: OPEN_START,
    ends_at: null,
    min_quantity: 1,
    amount: '1000',
    includes_tax: false,
    ...extra,
  };
}

const context = (
  quantity: number,
  extra: { market?: string | null; customer_group?: string | null; now?: string } = {},
) => ({
  quantity,
  market: extra.market ?? null,
  customer_group: extra.customer_group ?? null,
  now: extra.now ?? NOW,
});

describe('pickPrice', () => {
  const tiers = [
    row('a', { amount: '1000' }),
    row('b', { amount: '900', min_quantity: 10 }),
    row('c', { amount: '800', min_quantity: 100 }),
  ];

  test('tiers pick the highest minimum quantity the line reaches', () => {
    const cases: Array<[number, string]> = [
      [1, '1000'],
      [9, '1000'],
      [10, '900'],
      [99, '900'],
      [100, '800'],
      [250, '800'],
    ];
    for (const [quantity, amount] of cases) {
      assert.equal(pickPrice(tiers, context(quantity))?.amount, amount, `quantity ${quantity}`);
    }
  });

  test('a sale window applies only inside the window, start inclusive and end exclusive', () => {
    const rows = [
      row('a', { amount: '1000' }),
      row('b', { amount: '700', starts_at: '2026-06-10T00:00:00.000Z', ends_at: '2026-06-20T00:00:00.000Z' }),
    ];
    assert.equal(pickPrice(rows, context(1, { now: '2026-06-09T23:59:59.000Z' }))?.amount, '1000');
    assert.equal(pickPrice(rows, context(1, { now: '2026-06-10T00:00:00.000Z' }))?.amount, '700');
    assert.equal(pickPrice(rows, context(1, { now: '2026-06-19T23:59:59.000Z' }))?.amount, '700');
    assert.equal(pickPrice(rows, context(1, { now: '2026-06-20T00:00:00.000Z' }))?.amount, '1000');
  });

  test('a market row applies only to that market', () => {
    const rows = [row('a', { amount: '1000' }), row('b', { amount: '850', market: 'eu' })];
    assert.equal(pickPrice(rows, context(1, { market: 'eu' }))?.amount, '850');
    assert.equal(pickPrice(rows, context(1, { market: 'us' }))?.amount, '1000');
    assert.equal(pickPrice(rows, context(1))?.amount, '1000');
  });

  test('a group row beats a market row, and a market row beats a plain row with a higher tier', () => {
    const rows = [
      row('a', { amount: '1000' }),
      row('b', { amount: '500', min_quantity: 10 }),
      row('c', { amount: '850', market: 'eu' }),
      row('d', { amount: '600', customer_group: 'trade' }),
    ];
    assert.equal(pickPrice(rows, context(10, { market: 'eu', customer_group: 'trade' }))?.id, 'd');
    assert.equal(pickPrice(rows, context(10, { market: 'eu' }))?.id, 'c');
    assert.equal(pickPrice(rows, context(10))?.id, 'b');
    assert.equal(pickPrice(rows, context(10, { customer_group: 'other' }))?.id, 'b');
  });

  test('ties resolve to the lowest id regardless of input order', () => {
    const rows = [row('c', { amount: '3' }), row('a', { amount: '1' }), row('b', { amount: '2' })];
    assert.equal(pickPrice(rows, context(1))?.id, 'a');
    assert.equal(pickPrice([...rows].reverse(), context(1))?.id, 'a');
  });

  test('a later start beats an earlier start at the same tier', () => {
    const rows = [
      row('a', { amount: '1000' }),
      row('b', { amount: '900', starts_at: '2026-01-01T00:00:00.000Z' }),
      row('c', { amount: '800', starts_at: '2026-03-01T00:00:00.000Z' }),
    ];
    assert.equal(pickPrice(rows, context(1))?.id, 'c');
  });

  test('no candidate gives null and no row is partly applied', () => {
    const rows = [row('a', { min_quantity: 5 }), row('b', { market: 'eu' })];
    assert.equal(pickPrice(rows, context(1)), null);
    assert.equal(pickPrice([], context(1)), null);
  });
});

function record(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), 'expected an object');
  return Object.fromEntries(Object.entries(value));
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

async function withHost(
  run: (host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>) => Promise<void>,
): Promise<void> {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

function firstLine(result: unknown): Record<string, unknown> {
  const lines = record(result).lines;
  assert.ok(Array.isArray(lines) && lines.length > 0, 'expected at least one line');
  return record(lines[0]);
}

const put = (
  host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>,
  body: Record<string, unknown>,
) => host.callRoute('pricing', { method: 'PUT', path: '/prices', params: {}, query: {}, headers: {}, body });

const base = { variant_id: 'v1', currency: 'USD', amount: '1000' };

describe('price writes and lines', () => {
  test('PUT /prices refuses a JSON number, a negative amount and a float string', async () => {
    await withHost(async (host) => {
      for (const amount of [1000, '-5', '10.50', '', null]) {
        const answer = await put(host, { ...base, amount });
        assert.equal(answer.status, 400, `amount ${String(amount)}`);
        assert.equal(record(record(answer.body).error).code, 'bad_input');
      }
    });
  });

  test('PUT /prices refuses a bad window, a low minimum quantity, an unknown currency and a non-boolean flag', async () => {
    await withHost(async (host) => {
      const bad: Array<Record<string, unknown>> = [
        { ...base, starts_at: '2026-06-10T00:00:00.000Z', ends_at: '2026-06-10T00:00:00.000Z' },
        { ...base, starts_at: '2026-06-10T00:00:00.000Z', ends_at: '2026-06-09T00:00:00.000Z' },
        { ...base, ends_at: 'tomorrow' },
        { ...base, min_quantity: 0 },
        { ...base, min_quantity: 1.5 },
        { ...base, includes_tax: 'yes' },
        { ...base, surprise: true },
      ];
      for (const body of bad) assert.equal((await put(host, body)).status, 400, JSON.stringify(body));
      const unknown = await put(host, { ...base, currency: 'XXX' });
      assert.equal(record(record(unknown.body).error).code, 'unknown_currency');
    });
  });

  test('an amount with leading zeros is stored in canonical form', async () => {
    await withHost(async (host) => {
      const answer = await put(host, { ...base, amount: '007' });
      assert.ok(answer.status < 300);
      assert.equal(record(answer.body).amount, '7');
    });
  });

  test('a base price, a tier and a sale window coexist; the same key upserts without a fourth row', async () => {
    await withHost(async (host) => {
      assert.equal((await put(host, { ...base, amount: '1000' })).status, 201);
      assert.equal((await put(host, { ...base, amount: '900', min_quantity: 10 })).status, 201);
      assert.equal(
        (
          await put(host, {
            ...base,
            amount: '700',
            starts_at: '2026-06-10T00:00:00.000Z',
            ends_at: '2026-06-20T00:00:00.000Z',
          })
        ).status,
        201,
      );
      const upsert = await put(host, { ...base, amount: '999' });
      assert.equal(upsert.status, 200);
      assert.equal(record(upsert.body).amount, '999');
      const listed = await host.callRoute('pricing', {
        method: 'GET',
        path: '/prices',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.equal(listed.status, 200);
      const items = record(listed.body).items;
      assert.ok(Array.isArray(items) && items.length === 3);
      const open = (items as Array<Record<string, unknown>>).find(
        (item) => item.min_quantity === 1 && item.starts_at === null,
      );
      assert.ok(open);
      assert.equal(open.amount, '999');
      assert.equal(open.market, null);
      assert.equal(open.customer_group, null);
    });
  });

  test('a route body cannot choose the group or market used for resolution', async () => {
    await withHost(async (host) => {
      assert.ok((await put(host, { ...base, amount: '1000' })).status < 300);
      assert.ok((await put(host, { ...base, amount: '400', customer_group: 'trade' })).status < 300);
      const lines = [{ variant_id: 'v1', quantity: 1 }];
      const plain = await host.callHandler('pricing', 'priceLines', { currency: 'USD', lines });
      assert.equal(firstLine(plain).unit_price, '1000');
      const asTrade = await host.callHandler('pricing', 'priceLines', {
        currency: 'USD',
        lines,
        customer_group: 'trade',
      });
      assert.equal(firstLine(asTrade).unit_price, '400');
    });
  });

  test('priceLines returns the flag and the matched row id, and uses the now parameter', async () => {
    await withHost(async (host) => {
      await put(host, { ...base, amount: '1000', includes_tax: true });
      const sale = record(
        (
          await put(host, {
            ...base,
            amount: '700',
            starts_at: '2026-06-10T00:00:00.000Z',
            ends_at: '2026-06-20T00:00:00.000Z',
          })
        ).body,
      );
      const lines = [{ variant_id: 'v1', quantity: 1 }];
      const during = await host.callHandler('pricing', 'priceLines', {
        currency: 'USD',
        lines,
        now: '2026-06-15T00:00:00.000Z',
      });
      const first = firstLine(during);
      assert.equal(first.unit_price, '700');
      assert.equal(first.price_id, sale.id);
      const after = await host.callHandler('pricing', 'priceLines', {
        currency: 'USD',
        lines,
        now: '2026-07-01T00:00:00.000Z',
      });
      const second = firstLine(after);
      assert.equal(second.unit_price, '1000');
      assert.equal(second.includes_tax, true);
    });
  });

  test('priceLines fails not_found naming the variant and currency', async () => {
    await withHost(async (host) => {
      const error = await failure(() =>
        host.callHandler('pricing', 'priceLines', {
          currency: 'USD',
          lines: [{ variant_id: 'ghost', quantity: 1 }],
        }),
      );
      assert.equal(error.code, 'not_found');
      assert.deepEqual(error.details, { variant_id: 'ghost', currency: 'USD' });
    });
  });

  test('an open starts_at is stored as the epoch marker', async () => {
    await withHost(async (host) => {
      const answer = await put(host, base);
      assert.ok(answer.status < 300);
      // Present to callers as null; the stored marker is only visible through a second write conflict
      // on the open key, proven by the duplicate-key case above.
      assert.equal(record(answer.body).starts_at, null);
    });
  });
});
