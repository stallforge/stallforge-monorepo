import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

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

const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
) =>
  host.callRoute('privacy-retention', {
    method,
    path: pathName,
    params,
    query: {},
    headers: {},
    body,
  });

test('export returns privacy-held rows for one customer only', async () => {
  await withHost(async (host) => {
    await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-export-a',
      purpose: 'marketing',
      granted: true,
      policy_version: 'v1',
    });
    await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-export-b',
      purpose: 'marketing',
      granted: true,
      policy_version: 'v1',
    });
    await route(host, 'POST', '/privacy/legal-holds', {
      customer_id: 'cust-export-a',
      case_ref: 'CASE-A',
    });

    const exported = await route(host, 'GET', '/privacy/customers/cust-export-a/export', null, {
      customer_id: 'cust-export-a',
    });
    assert.equal(exported.status, 200);
    const body = exported.body as {
      customer_id: string;
      consents: Array<{ customer_id: string }>;
      legal_holds: Array<{ customer_id: string }>;
      erasure_requests: unknown[];
      ledger: unknown[];
      ledger_truncated: boolean;
      scope_note: string;
    };
    assert.equal(body.customer_id, 'cust-export-a');
    assert.equal(body.consents.length, 1);
    assert.equal(body.consents[0].customer_id, 'cust-export-a');
    assert.equal(body.legal_holds.length, 1);
    assert.equal(body.legal_holds[0].customer_id, 'cust-export-a');
    assert.match(body.scope_note, /only what the privacy plugin stores/);
  });
});

test('export sets ledger_truncated when more than 200 ledger entries exist', async () => {
  await withHost(async (host) => {
    for (let i = 0; i < 201; i += 1) {
      const result = await route(host, 'POST', '/privacy/consents', {
        customer_id: 'cust-trunc',
        purpose: 'marketing',
        granted: i % 2 === 0,
        policy_version: `v${i}`,
      });
      assert.ok(result.status === 200 || result.status === 201, JSON.stringify(result.body));
    }
    const exported = await route(host, 'GET', '/privacy/customers/cust-trunc/export', null, {
      customer_id: 'cust-trunc',
    });
    assert.equal(exported.status, 200);
    const body = exported.body as { ledger: unknown[]; ledger_truncated: boolean };
    assert.equal(body.ledger.length, 200);
    assert.equal(body.ledger_truncated, true);
  });
});
