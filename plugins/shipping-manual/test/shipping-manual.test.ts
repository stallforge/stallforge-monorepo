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

const call = (host: Host, handler: string, input: Record<string, unknown>) =>
  host.callHandler('shipping-manual', handler, input);

async function putOption(
  host: Host,
  body: {
    label: string;
    amount: string;
    currency: string;
    estimated_days: number;
    countries: string[];
    active?: boolean;
  },
) {
  const answer = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/options',
    params: {},
    query: {},
    headers: {},
    body,
  });
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
  return answer.body as { id: string; label: string; countries: string[] };
}

test('listRates returns options for the destination country; unmatched returns empty rates', async () => {
  await withHost(async (host) => {
    await putOption(host, {
      label: 'US Ground',
      amount: '500',
      currency: 'USD',
      estimated_days: 5,
      countries: ['US', 'PR'],
    });
    await putOption(host, {
      label: 'EU Parcel',
      amount: '1200',
      currency: 'EUR',
      estimated_days: 7,
      countries: ['DE', 'FR'],
    });

    const us = (await call(host, 'listRates', {
      order_id: 'o1',
      destination: { country: 'US' },
      parcels: [{ weight_grams: 500 }],
    })) as {
      rates: Array<{ rate_id: string; label: string; amount: string; currency: string; estimated_days: number }>;
    };
    assert.equal(us.rates.length, 1);
    assert.equal(us.rates[0].label, 'US Ground');
    assert.equal(us.rates[0].amount, '500');
    assert.equal(us.rates[0].currency, 'USD');
    assert.equal(us.rates[0].estimated_days, 5);
    assert.equal(typeof us.rates[0].rate_id, 'string');
    assert.ok(us.rates[0].rate_id.length > 0);

    const none = (await call(host, 'listRates', {
      order_id: 'o2',
      destination: { country: 'JP' },
      parcels: [{ weight_grams: 500 }],
    })) as { rates: unknown[] };
    assert.deepEqual(none.rates, []);
  });
});

test('createShipment, getTracking and cancelShipment round-trip through the shipments table', async () => {
  await withHost(async (host) => {
    const made = (await call(host, 'createShipment', {
      order_id: 'o1',
      destination: { country: 'US' },
      items: [{ sku: 'A', quantity: 1 }],
    })) as {
      shipment_id: string;
      status: string;
      tracking_number: string | null;
      label_url: string | null;
    };
    assert.equal(typeof made.shipment_id, 'string');
    assert.ok(made.shipment_id.length > 0);
    assert.equal(made.status, 'created');
    assert.equal(made.tracking_number, null);
    assert.equal(made.label_url, null);

    const tracking = (await call(host, 'getTracking', { shipment_id: made.shipment_id })) as {
      status: string;
      events: Array<{ at: string; status: string; note: string | null }>;
    };
    assert.equal(tracking.status, 'created');
    assert.ok(Array.isArray(tracking.events));
    assert.ok(tracking.events.length >= 1);
    assert.equal(tracking.events[0].status, 'created');

    const canceled = (await call(host, 'cancelShipment', { shipment_id: made.shipment_id })) as {
      status: string;
    };
    assert.equal(canceled.status, 'canceled');

    await assert.rejects(
      () => call(host, 'getTracking', { shipment_id: 'nope' }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('the fulfillment slot suite passes against this plugin', async () => {
  const report = await runSlotSuite('fulfillment', dir);
  const failed = report.results.filter((item) => item.status !== 'pass');
  assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  assert.equal(report.ok, true);
  assert.ok(report.results.length > 0);
});
