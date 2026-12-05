import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { runSlotSuite } from '#sdk/slot-suites';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

test('calculate returns zero tax named No tax; record answers recorded true', async () => {
  await withHost(async (host) => {
    const result = (await host.callHandler('tax-manual', 'calculate', {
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

    const recorded = (await host.callHandler('tax-manual', 'record', {
      order_id: 'o1',
      currency: 'USD',
      total_tax: '0',
    })) as { recorded: boolean };
    assert.equal(recorded.recorded, true);
  });
});

test('the tax slot suite passes against this plugin', async () => {
  const report = await runSlotSuite('tax', dir);
  const failed = report.results.filter((item) => item.status !== 'pass');
  assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  assert.equal(report.ok, true);
  assert.ok(report.results.length > 0);
});
