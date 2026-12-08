import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const customersDir = path.resolve(dir, '../customers');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  emitExternal: (name: string, payload?: unknown) => Promise<{ delivered: number }>;
  runJob: (plugin: string, id: string) => Promise<unknown>;
};

async function withHost(run: (host: Host) => Promise<void>, loadCustomers = false) {
  const host = (await createTestkitAdapter().create()) as unknown as Host;
  try {
    if (loadCustomers) {
      const customers = await host.load(customersDir);
      assert.equal(customers.state, 'active', customers.errors.join('; '));
    }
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
  query: Record<string, string> = {},
) =>
  host.callRoute('privacy-retention', {
    method,
    path: pathName,
    params,
    query,
    headers: {},
    body,
  });

test('ledger source guard: only ledger.ts names the table and it only inserts', () => {
  const srcDir = path.join(dir, 'src');
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const forbidden = ['update', 'delete', 'batch', 'adjust', 'insert_if_absent'].map((op) => `data.${op}`);
  for (const file of readdirSync(srcDir).filter((name) => name.endsWith('.ts'))) {
    const text = strip(readFileSync(path.join(srcDir, file), 'utf8'));
    if (file === 'ledger.ts') {
      for (const op of forbidden) {
        assert.equal(text.includes(op), false, `ledger.ts must not call ${op}`);
      }
    } else {
      assert.equal(text.includes('privacy_ledger'), false, `${file} must not name the ledger table`);
    }
  }
});

test('manifest route test: exactly one GET /privacy/ledger route', () => {
  const manifest = JSON.parse(readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as {
    routes: Array<{ method: string; path: string; handler: string }>;
  };
  const ledgerRoutes = manifest.routes.filter((routeItem) => routeItem.path.startsWith('/privacy/ledger'));
  assert.equal(ledgerRoutes.length, 1);
  assert.equal(ledgerRoutes[0].method, 'GET');
  assert.equal(
    manifest.routes.some((routeItem) => /ledger.*(delete|update|remove|edit)/i.test(routeItem.handler)),
    false,
  );
});

test('three-page cursor test lists ledger without gaps or repeats', async () => {
  await withHost(async (host) => {
    for (let i = 0; i < 7; i += 1) {
      const result = await route(host, 'POST', '/privacy/consents', {
        customer_id: 'cust-ledger',
        purpose: 'marketing',
        granted: i % 2 === 0,
        policy_version: `v${i}`,
      });
      assert.ok(result.status === 200 || result.status === 201, JSON.stringify(result.body));
    }

    const ids: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const listed = await route(
        host,
        'GET',
        '/privacy/ledger',
        null,
        {},
        {
          limit: '2',
          ...(cursor ? { cursor } : {}),
        },
      );
      assert.equal(listed.status, 200, JSON.stringify(listed.body));
      const body = listed.body as { items: Array<{ id: string }>; next_cursor: string | null };
      for (const item of body.items) ids.push(item.id);
      cursor = body.next_cursor ?? undefined;
      if (page < 2) assert.ok(cursor);
    }
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, 6);
  });
});

test('ledger supports order filters and rejects bad from', async () => {
  await withHost(async (host) => {
    await route(host, 'POST', '/privacy/consents', {
      customer_id: 'cust-filter',
      purpose: 'marketing',
      granted: true,
      policy_version: 'v1',
    });
    const asc = await route(host, 'GET', '/privacy/ledger', null, {}, { order: 'asc', limit: '50' });
    assert.equal(asc.status, 200);
    const desc = await route(
      host,
      'GET',
      '/privacy/ledger',
      null,
      {},
      {
        order: 'desc',
        kind: 'consent_granted',
        customer_id: 'cust-filter',
        limit: '50',
      },
    );
    assert.equal(desc.status, 200);
    assert.ok((desc.body as { items: unknown[] }).items.length >= 1);

    const badFrom = await route(host, 'GET', '/privacy/ledger', null, {}, { from: 'yesterday' });
    assert.equal(badFrom.status, 400);
    assert.equal((badFrom.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('no-personal-data scan over ledger and export after a full flow', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const email = 'ledger.scan@example.com';
    const hash = createHash('sha256').update(email).digest('hex');
    const created = await host.callRoute('customers', {
      method: 'POST',
      path: '/customers',
      params: {},
      query: {},
      headers: {},
      body: { email, first_name: 'Ada', last_name: 'Lovelace' },
    });
    const customerId = (created.body as { id: string }).id;

    await route(host, 'POST', '/privacy/legal-holds', {
      customer_id: customerId,
      case_ref: 'CASE-SCAN',
    });
    await host.emitExternal('customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T20:00:00.000Z',
      email_hash: hash,
    });
    const holds = await route(host, 'GET', '/privacy/legal-holds', null, {}, { customer_id: customerId });
    const holdId = (holds.body as { items: Array<{ id: string }> }).items[0].id;
    await route(host, 'POST', `/privacy/legal-holds/${holdId}/release`, null, { id: holdId });
    await host.runJob('privacy-retention', 'reconcile-erasure');
    await route(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'anonymize', retention_days: 30 },
      { data_class: 'customers' },
    );
    await route(host, 'POST', '/privacy/consents', {
      customer_id: customerId,
      purpose: 'marketing',
      granted: true,
      policy_version: 'v9',
    });

    const ledger = await route(host, 'GET', '/privacy/ledger', null, {}, { limit: '200' });
    const exported = await route(host, 'GET', `/privacy/customers/${customerId}/export`, null, {
      customer_id: customerId,
    });
    const text = `${JSON.stringify(ledger.body)}\n${JSON.stringify(exported.body)}`;
    assert.equal(text.includes('@'), false);
    assert.equal(text.includes(hash), false);
    assert.equal(text.includes('"first_name"'), false);
    assert.equal(text.includes('Ada'), false);
    assert.equal(text.includes('Lovelace'), false);
  }, true);
});
