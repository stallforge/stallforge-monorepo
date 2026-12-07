import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { runSlotSuite } from '#sdk/slot-suites';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'exchange-rate-manual';

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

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

const route = (host: Host, method: string, pathName: string, body: unknown = null) =>
  host.callRoute(PLUGIN, { method, path: pathName, params: {}, query: {}, headers: {}, body });

const day = (offset: number): string => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

test('the exchange-rate slot suite passes against this plugin', async () => {
  const report = await runSlotSuite('exchange-rate', dir, { allowRelative: true });
  const failed = report.results.filter((item) => item.status !== 'pass');
  assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  assert.equal(report.ok, true);
  assert.ok(report.results.length > 0);
});

test('put then getRate returns the stored rate with source manual, and a second put on the same day updates the same row', async () => {
  await withHost(async (host) => {
    const created = await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.92' });
    assert.equal(created.status, 201);
    const createdBody = created.body as { id: string; base: string; quote: string; rate: string; as_of: string };
    assert.equal(createdBody.base, 'USD');
    assert.equal(createdBody.quote, 'EUR');
    assert.equal(createdBody.rate, '0.92');
    assert.equal(createdBody.as_of, day(0));

    const got = (await host.callHandler(PLUGIN, 'getRate', { base: 'USD', quote: 'EUR' })) as {
      base: string;
      quote: string;
      rate: string;
      as_of: string;
      source: string;
    };
    assert.equal(got.rate, '0.92');
    assert.equal(got.source, 'manual');
    assert.equal(got.as_of, day(0));

    const updated = await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.91' });
    assert.equal(updated.status, 200);
    const updatedBody = updated.body as { id: string; rate: string };
    assert.equal(updatedBody.id, createdBody.id);
    assert.equal(updatedBody.rate, '0.91');

    const again = (await host.callHandler(PLUGIN, 'getRate', { base: 'USD', quote: 'EUR' })) as { rate: string };
    assert.equal(again.rate, '0.91');
  });
});

test('same currency returns 1 without a stored row, and AAA to BBB is not_found', async () => {
  await withHost(async (host) => {
    const same = (await host.callHandler(PLUGIN, 'getRate', { base: 'USD', quote: 'USD' })) as {
      rate: string;
      source: string;
    };
    assert.equal(same.rate, '1');
    assert.equal(same.source, 'manual');

    await assert.rejects(
      () => host.callHandler(PLUGIN, 'getRate', { base: 'AAA', quote: 'BBB' }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('a rate dated tomorrow is not returned by getRate or listRates; with date set to tomorrow getRate returns it', async () => {
  await withHost(async (host) => {
    const tomorrow = day(1);
    const yesterday = day(-1);
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.95', as_of: tomorrow });
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'GBP', rate: '0.80', as_of: yesterday });

    await assert.rejects(
      () => host.callHandler(PLUGIN, 'getRate', { base: 'USD', quote: 'EUR' }),
      (error: { code?: string }) => error.code === 'not_found',
    );

    const listed = (await host.callHandler(PLUGIN, 'listRates', { base: 'USD' })) as {
      rates: Array<{ quote: string; rate: string }>;
    };
    assert.deepEqual(
      listed.rates.map((row) => row.quote),
      ['GBP'],
    );

    const scheduled = (await host.callHandler(PLUGIN, 'getRate', {
      base: 'USD',
      quote: 'EUR',
      date: tomorrow,
    })) as { rate: string; as_of: string };
    assert.equal(scheduled.rate, '0.95');
    assert.equal(scheduled.as_of, tomorrow);

    const past = (await host.callHandler(PLUGIN, 'getRate', { base: 'USD', quote: 'GBP' })) as {
      rate: string;
      as_of: string;
    };
    assert.equal(past.rate, '0.80');
    assert.equal(past.as_of, yesterday);
  });
});

test('getRate with a date returns only the row for that exact day', async () => {
  await withHost(async (host) => {
    const earlier = day(-2);
    const target = day(-1);
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.90', as_of: earlier });
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.91', as_of: target });

    const exact = (await host.callHandler(PLUGIN, 'getRate', {
      base: 'USD',
      quote: 'EUR',
      date: target,
    })) as { rate: string; as_of: string };
    assert.equal(exact.rate, '0.91');
    assert.equal(exact.as_of, target);

    await assert.rejects(
      () => host.callHandler(PLUGIN, 'getRate', { base: 'USD', quote: 'EUR', date: day(-3) }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('no inverse is invented: after storing USD to EUR, getRate EUR to USD is not_found', async () => {
  await withHost(async (host) => {
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.92' });
    await assert.rejects(
      () => host.callHandler(PLUGIN, 'getRate', { base: 'EUR', quote: 'USD' }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('listRates returns the latest row per quote sorted by quote, and an empty list for a base with no rows', async () => {
  await withHost(async (host) => {
    const empty = (await host.callHandler(PLUGIN, 'listRates', { base: 'JPY' })) as { rates: unknown[] };
    assert.deepEqual(empty.rates, []);

    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'GBP', rate: '0.79', as_of: day(-2) });
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.90', as_of: day(-2) });
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.91', as_of: day(-1) });

    const listed = (await host.callHandler(PLUGIN, 'listRates', { base: 'USD' })) as {
      rates: Array<{ quote: string; rate: string; as_of: string }>;
    };
    assert.deepEqual(
      listed.rates.map((row) => ({ quote: row.quote, rate: row.rate })),
      [
        { quote: 'EUR', rate: '0.91' },
        { quote: 'GBP', rate: '0.79' },
      ],
    );
  });
});

test('putRate refuses bad rates, currencies, days and unknown fields', async () => {
  await withHost(async (host) => {
    const badRates: unknown[] = [0, '0', '0.000', '-1', 'abc', 0.92, '1000000000000', '1.0000000000001'];
    for (const rate of badRates) {
      const answer = await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate });
      assert.equal(answer.status, 400, `rate ${String(rate)}`);
      assert.equal((answer.body as { error: { code: string } }).error.code, 'bad_input', `rate ${String(rate)}`);
    }

    const unknownCurrency = await route(host, 'PUT', '/rates', { base: 'USD', quote: 'ZZZ', rate: '1.1' });
    assert.equal(unknownCurrency.status, 400);
    assert.equal((unknownCurrency.body as { error: { code: string } }).error.code, 'unknown_currency');

    const same = await route(host, 'PUT', '/rates', { base: 'USD', quote: 'USD', rate: '1.1' });
    assert.equal(same.status, 400);
    assert.equal((same.body as { error: { code: string } }).error.code, 'bad_input');

    const badDay = await route(host, 'PUT', '/rates', {
      base: 'USD',
      quote: 'EUR',
      rate: '0.92',
      as_of: '2026-02-30',
    });
    assert.equal(badDay.status, 400);
    assert.equal((badDay.body as { error: { code: string } }).error.code, 'bad_input');

    const unknownField = await route(host, 'PUT', '/rates', {
      base: 'USD',
      quote: 'EUR',
      rate: '0.92',
      extra: true,
    });
    assert.equal(unknownField.status, 400);
    assert.equal((unknownField.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('GET /rates lists newest first, filters by base, and paginates', async () => {
  await withHost(async (host) => {
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.90', as_of: day(-2) });
    await route(host, 'PUT', '/rates', { base: 'USD', quote: 'GBP', rate: '0.80', as_of: day(-1) });
    await route(host, 'PUT', '/rates', { base: 'EUR', quote: 'USD', rate: '1.10', as_of: day(0) });

    const firstPage = await route(host, 'GET', '/rates', null);
    // Override helper: call with query via callRoute directly for limit.
    const pageOne = await host.callRoute(PLUGIN, {
      method: 'GET',
      path: '/rates',
      params: {},
      query: { limit: 2 },
      headers: {},
      body: null,
    });
    assert.equal(pageOne.status, 200);
    const bodyOne = pageOne.body as { items: Array<{ base: string; quote: string }>; next_cursor: string | null };
    assert.equal(bodyOne.items.length, 2);
    assert.ok(bodyOne.next_cursor);

    const pageTwo = await host.callRoute(PLUGIN, {
      method: 'GET',
      path: '/rates',
      params: {},
      query: { limit: 2, cursor: bodyOne.next_cursor },
      headers: {},
      body: null,
    });
    assert.equal((pageTwo.body as { items: unknown[] }).items.length, 1);

    const filtered = await host.callRoute(PLUGIN, {
      method: 'GET',
      path: '/rates',
      params: {},
      query: { base: 'USD' },
      headers: {},
      body: null,
    });
    const usdItems = (filtered.body as { items: Array<{ base: string }> }).items;
    assert.ok(usdItems.length >= 2);
    assert.ok(usdItems.every((row) => row.base === 'USD'));
    assert.equal(firstPage.status, 200);

    for (const limit of [0, 201]) {
      const bad = await host.callRoute(PLUGIN, {
        method: 'GET',
        path: '/rates',
        params: {},
        query: { limit },
        headers: {},
        body: null,
      });
      assert.equal(bad.status, 400);
      assert.equal((bad.body as { error: { code: string } }).error.code, 'bad_input');
    }
  });
});

test('DELETE /rates/:id removes a row and a second delete is not_found', async () => {
  await withHost(async (host) => {
    const created = await route(host, 'PUT', '/rates', { base: 'USD', quote: 'EUR', rate: '0.92' });
    const id = (created.body as { id: string }).id;
    const deleted = await host.callRoute(PLUGIN, {
      method: 'DELETE',
      path: `/rates/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(deleted.status, 200);
    assert.equal((deleted.body as { deleted: boolean }).deleted, true);

    const again = await host.callRoute(PLUGIN, {
      method: 'DELETE',
      path: `/rates/${id}`,
      params: { id },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(again.status, 404);
    assert.equal((again.body as { error: { code: string } }).error.code, 'not_found');
  });
});
