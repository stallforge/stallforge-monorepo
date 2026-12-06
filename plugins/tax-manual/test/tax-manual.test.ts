import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { runSlotSuite } from '#sdk/slot-suites';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'tax-manual';

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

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

const route = (host: Host, method: string, pathName: string, body: unknown = null) =>
  host.callRoute(PLUGIN, { method, path: pathName, params: {}, query: {}, headers: {}, body });

const rateBody = (extra: Record<string, unknown> = {}) => ({
  country: 'IN',
  tax_class: 'standard',
  rate_bps: 1800,
  name: 'GST 18',
  jurisdiction: 'IN',
  ...extra,
});

test('calculate returns zero tax named No tax; record answers recorded true', async () => {
  await withHost(async (host) => {
    const result = (await host.callHandler(PLUGIN, 'calculate', {
      currency: 'USD',
      ship_to: { country: 'US', region: 'US-CA', postal_code: '94105' },
      lines: [
        { line_id: 'l1', amount: '1000', quantity: 1 },
        { line_id: 'l2', amount: '250', quantity: 2, tax_class: 'standard' },
      ],
      shipping: '500',
    })) as {
      lines: Array<{ line_id: string; tax: string; rate_bps: number; name: string }>;
      shipping_tax: string;
      total_tax: string;
    };

    assert.equal(result.lines.length, 2);
    assert.equal(result.lines[0].line_id, 'l1');
    assert.equal(result.lines[0].tax, '0');
    assert.equal(result.lines[0].rate_bps, 0);
    assert.equal(result.lines[0].name, 'No tax');
    assert.equal(result.lines[1].tax, '0');
    assert.equal(result.lines[1].name, 'No tax');
    assert.equal(result.shipping_tax, '0');
    assert.equal(result.total_tax, '0');

    const recorded = (await host.callHandler(PLUGIN, 'record', {
      order_id: 'o1',
      currency: 'USD',
      total_tax: '0',
    })) as { recorded: boolean };
    assert.equal(recorded.recorded, true);
  });
});

test('the tax slot suite passes against this plugin', async () => {
  // Source stays multi-file for the matcher; published bundles are still one file.
  const report = await runSlotSuite('tax', dir, { allowRelative: true });
  const failed = report.results.filter((item) => item.status !== 'pass');
  assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  assert.equal(report.ok, true);
  assert.ok(report.results.length > 0);
});

describe('tax classes', () => {
  test('standard exists once, also after a second activation', async () => {
    await withHost(async (host) => {
      await host.unload(PLUGIN);
      assert.equal((await host.load(dir)).state, 'active');
      const answer = await route(host, 'GET', '/classes');
      assert.deepEqual(
        list(record(answer.body).items).map((row) => row.code),
        ['standard'],
      );
    });
  });

  test('a class code takes a to z, digits and dashes only', async () => {
    await withHost(async (host) => {
      assert.ok((await route(host, 'PUT', '/classes', { code: 'reduced-5', label: 'Reduced' })).status < 300);
      for (const code of ['Reduced', 'has space', '', 'under_score', 'x'.repeat(40)]) {
        assert.equal((await route(host, 'PUT', '/classes', { code, label: 'x' })).status, 400, code);
      }
    });
  });

  test('standard cannot be deleted and a class that a rule uses cannot be deleted', async () => {
    await withHost(async (host) => {
      const refused = await host.callRoute(PLUGIN, {
        method: 'DELETE',
        path: '/classes/standard',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.equal(refused.status, 409);
      await route(host, 'PUT', '/classes', { code: 'reduced', label: 'Reduced' });
      await route(host, 'PUT', '/rates', rateBody({ tax_class: 'reduced', rate_bps: 500 }));
      const used = await host.callRoute(PLUGIN, {
        method: 'DELETE',
        path: '/classes/reduced',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.equal(used.status, 409);
      await route(host, 'PUT', '/classes', { code: 'spare', label: 'Spare' });
      const free = await host.callRoute(PLUGIN, {
        method: 'DELETE',
        path: '/classes/spare',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.ok(free.status < 300);
    });
  });
});

describe('rates', () => {
  test('rate_bps is an integer from 0 to 100000', async () => {
    await withHost(async (host) => {
      for (const rate_bps of [-1, 100001, 1.5, '1800', null]) {
        assert.equal((await route(host, 'PUT', '/rates', rateBody({ rate_bps }))).status, 400, String(rate_bps));
      }
      for (const rate_bps of [0, 1, 100000]) {
        assert.ok((await route(host, 'PUT', '/rates', rateBody({ rate_bps, name: `r${rate_bps}` }))).status < 300);
      }
    });
  });

  test('an unknown class, a bad country and an end before the start are refused', async () => {
    await withHost(async (host) => {
      const bad: Array<Record<string, unknown>> = [
        rateBody({ tax_class: 'nope' }),
        rateBody({ country: 'india' }),
        rateBody({ starts_at: '2026-06-10T00:00:00.000Z', ends_at: '2026-06-10T00:00:00.000Z' }),
        rateBody({ starts_at: '2026-06-10T00:00:00.000Z', ends_at: '2026-06-09T00:00:00.000Z' }),
        rateBody({ priority: -1 }),
        rateBody({ active: 'yes' }),
      ];
      for (const body of bad) {
        assert.equal((await route(host, 'PUT', '/rates', body)).status, 400, JSON.stringify(body));
      }
    });
  });
});

describe('calculate', () => {
  const ask = (host: Host, extra: Record<string, unknown> = {}) =>
    host.callHandler(PLUGIN, 'calculate', {
      currency: 'INR',
      ship_to: { country: 'IN', region: 'IN-KA' },
      lines: [{ line_id: 'l1', amount: '1000', tax_class: null, quantity: 1 }],
      ...extra,
    });

  test('a destination with no rule is taxed at zero', async () => {
    await withHost(async (host) => {
      const result = record(await ask(host));
      assert.equal(result.total_tax, '0');
      assert.equal(result.shipping_tax, '0');
    });
  });

  test('the regional rule with the higher priority wins and the line carries jurisdiction and rounding', async () => {
    await withHost(async (host) => {
      await route(host, 'PUT', '/rates', rateBody({ name: 'GST 18', rate_bps: 1800 }));
      await route(
        host,
        'PUT',
        '/rates',
        rateBody({
          name: 'GST KA',
          region: 'IN-KA',
          rate_bps: 2000,
          priority: 1,
          jurisdiction: 'IN-KA',
        }),
      );
      const result = record(await ask(host));
      assert.deepEqual(list(result.lines), [
        {
          line_id: 'l1',
          tax: '200',
          rate_bps: 2000,
          name: 'GST KA',
          jurisdiction: 'IN-KA',
          rounding: 'half_up',
        },
      ]);
      assert.equal(result.total_tax, '200');
    });
  });

  test('shipping tax follows the shipping_tax_class setting', async () => {
    await withHost(async (host) => {
      await route(host, 'PUT', '/classes', { code: 'reduced', label: 'Reduced' });
      await route(host, 'PUT', '/rates', rateBody({ rate_bps: 1800 }));
      await route(host, 'PUT', '/rates', rateBody({ tax_class: 'reduced', rate_bps: 500, name: 'Reduced' }));
      assert.equal(record(await ask(host, { shipping: '1000' })).shipping_tax, '180');
      await host.setSetting(PLUGIN, 'shipping_tax_class', 'reduced');
      assert.equal(record(await ask(host, { shipping: '1000' })).shipping_tax, '50');
    });
  });

  test('a bad amount is bad_input', async () => {
    await withHost(async (host) => {
      await assert.rejects(
        () => ask(host, { lines: [{ line_id: 'l1', amount: '-5', tax_class: null, quantity: 1 }] }),
        (error: unknown) => record(error).code === 'bad_input',
      );
    });
  });
});
