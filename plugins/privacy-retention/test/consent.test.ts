import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type AuditEntry = { plugin: string; action: string };
type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => AuditEntry[];
};

async function withHost(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create()) as unknown as Host;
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

test('consent-replay: grant withdrawal and replay behave correctly', async () => {
  await withHost(async (host) => {
    const first = await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-1',
      purpose: 'marketing',
      granted: true,
      policy_version: 'v1',
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const row = first.body as Record<string, unknown>;
    assert.equal(row.granted, true);
    assert.equal(typeof row.granted_at, 'string');
    assert.equal(row.withdrawn_at, null);
    assert.equal(row.policy_version, 'v1');

    const replay = await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-1',
      purpose: 'marketing',
      granted: true,
      policy_version: 'v1',
    });
    assert.equal(replay.status, 200);
    assert.equal((replay.body as { changed: boolean }).changed, false);
    assert.equal(host.audit().filter((entry) => entry.action === 'privacy.consent_granted').length, 1);

    const withdraw = await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-1',
      purpose: 'marketing',
      granted: false,
      policy_version: 'v2',
    });
    assert.equal(withdraw.status, 200);
    const withdrawn = withdraw.body as Record<string, unknown>;
    assert.equal(withdrawn.granted, false);
    assert.equal(typeof withdrawn.granted_at, 'string');
    assert.equal(typeof withdrawn.withdrawn_at, 'string');
    assert.equal(withdrawn.policy_version, 'v2');
    assert.equal(host.audit().filter((entry) => entry.action === 'privacy.consent_withdrawn').length, 1);
  });
});

test('consent validation rejects bad purpose granted and policy_version', async () => {
  await withHost(async (host) => {
    const badPurpose = await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-1',
      purpose: 'Bad Purpose',
      granted: true,
      policy_version: 'v1',
    });
    assert.equal(badPurpose.status, 400);

    const badGranted = await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-1',
      purpose: 'marketing',
      granted: 'yes',
      policy_version: 'v1',
    });
    assert.equal(badGranted.status, 400);

    const missingVersion = await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-1',
      purpose: 'marketing',
      granted: true,
    });
    assert.equal(missingVersion.status, 400);

    const oversized = await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-1',
      purpose: 'marketing',
      granted: true,
      policy_version: 'x'.repeat(65),
    });
    assert.equal(oversized.status, 400);
  });
});

test('consent list returns only the requested customer rows', async () => {
  await withHost(async (host) => {
    await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-a',
      purpose: 'marketing',
      granted: true,
      policy_version: 'v1',
    });
    await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-b',
      purpose: 'marketing',
      granted: true,
      policy_version: 'v1',
    });
    const listed = await route(host, 'GET', '/privacy/customers/cust-a/consents', null, {
      customer_id: 'cust-a',
    });
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<Record<string, unknown>> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].customer_id, 'cust-a');
  });
});
