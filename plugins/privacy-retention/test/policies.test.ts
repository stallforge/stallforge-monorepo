import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type AuditEntry = { plugin: string; action: string };
type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => AuditEntry[];
  callHandler: (plugin: string, handler: string, input?: unknown) => Promise<unknown>;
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

test('policy-warning: keep answers keep_forever_personal_data and anonymize does not', async () => {
  await withHost(async (host) => {
    const keep = await route(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'keep', no_delete: false },
      { data_class: 'customers' },
    );
    assert.equal(keep.status, 200, JSON.stringify(keep.body));
    const keepBody = keep.body as {
      warnings: Array<{ code: string; message: string }>;
      policy: Record<string, unknown>;
    };
    assert.equal(keepBody.warnings.length, 1);
    assert.equal(keepBody.warnings[0].code, 'keep_forever_personal_data');
    assert.match(keepBody.warnings[0].message, /privacy law/i);

    const anonymize = await route(
      host,
      'PUT',
      '/privacy/retention-policies/orders',
      { action: 'anonymize', retention_days: 30 },
      { data_class: 'orders' },
    );
    assert.equal(anonymize.status, 200);
    assert.deepEqual((anonymize.body as { warnings: unknown[] }).warnings, []);

    const listed = await route(host, 'GET', '/privacy/retention-policies');
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<Record<string, unknown>> }).items;
    assert.equal(items.length, 6);
    const customers = items.find((item) => item.data_class === 'customers');
    const carts = items.find((item) => item.data_class === 'carts');
    assert.ok(customers);
    assert.equal((customers.warnings as unknown[]).length, 1);
    assert.ok(carts);
    assert.equal(carts.configured, false);
    assert.equal(carts.action, 'keep');
    assert.deepEqual(carts.warnings, []);
  });
});

test('PUT validates classes actions and retention days', async () => {
  await withHost(async (host) => {
    for (const dataClass of ['audit_logs', 'carts', 'sessions', 'customers', 'orders', 'files']) {
      const ok = await route(
        host,
        'PUT',
        `/privacy/retention-policies/${dataClass}`,
        { action: 'delete', retention_days: 7 },
        { data_class: dataClass },
      );
      assert.equal(ok.status, 200, dataClass);
    }

    const badClass = await route(
      host,
      'PUT',
      '/privacy/retention-policies/secrets',
      { action: 'keep' },
      { data_class: 'secrets' },
    );
    assert.equal(badClass.status, 400);
    assert.equal((badClass.body as { error: { code: string } }).error.code, 'bad_input');

    const badAction = await route(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'archive' },
      { data_class: 'customers' },
    );
    assert.equal(badAction.status, 400);

    const keepWithDays = await route(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'keep', retention_days: 10 },
      { data_class: 'customers' },
    );
    assert.equal(keepWithDays.status, 400);

    const anonymizeNoDays = await route(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'anonymize' },
      { data_class: 'customers' },
    );
    assert.equal(anonymizeNoDays.status, 400);

    const zeroDays = await route(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'delete', retention_days: 0 },
      { data_class: 'customers' },
    );
    assert.equal(zeroDays.status, 400);

    const tooMany = await route(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'delete', retention_days: 36501 },
      { data_class: 'customers' },
    );
    assert.equal(tooMany.status, 400);
  });
});

test('PUT twice with same body is idempotent; changed body appends policy_set', async () => {
  await withHost(async (host) => {
    const first = await route(
      host,
      'PUT',
      '/privacy/retention-policies/files',
      { action: 'anonymize', retention_days: 14, no_delete: true },
      { data_class: 'files' },
    );
    assert.equal(first.status, 200);
    assert.equal((first.body as { changed: boolean }).changed, true);
    const version = (first.body as { policy: { version: number } }).policy.version;

    const second = await route(
      host,
      'PUT',
      '/privacy/retention-policies/files',
      { action: 'anonymize', retention_days: 14, no_delete: true },
      { data_class: 'files' },
    );
    assert.equal(second.status, 200);
    assert.equal((second.body as { changed: boolean }).changed, false);
    assert.equal((second.body as { policy: { version: number } }).policy.version, version);

    const policySets = host.audit().filter((entry) => entry.action === 'privacy.policy_set');
    assert.equal(policySets.length, 1);

    const third = await route(
      host,
      'PUT',
      '/privacy/retention-policies/files',
      { action: 'delete', retention_days: 21, no_delete: false },
      { data_class: 'files' },
    );
    assert.equal(third.status, 200);
    assert.equal((third.body as { changed: boolean }).changed, true);
    assert.equal(host.audit().filter((entry) => entry.action === 'privacy.policy_set').length, 2);
  });
});

test('get_retention_policy service returns stored and unconfigured policies', async () => {
  await withHost(async (host) => {
    await route(
      host,
      'PUT',
      '/privacy/retention-policies/sessions',
      { action: 'delete', retention_days: 90 },
      { data_class: 'sessions' },
    );
    const stored = (await host.callHandler('privacy-retention', 'getRetentionPolicyService', {
      data_class: 'sessions',
    })) as { policy: Record<string, unknown> };
    assert.equal(stored.policy.configured, true);
    assert.equal(stored.policy.action, 'delete');
    assert.equal(stored.policy.retention_days, 90);

    const unset = (await host.callHandler('privacy-retention', 'getRetentionPolicyService', {
      data_class: 'carts',
    })) as { policy: Record<string, unknown> };
    assert.equal(unset.policy.configured, false);
    assert.equal(unset.policy.action, 'keep');

    await assert.rejects(
      () => host.callHandler('privacy-retention', 'getRetentionPolicyService', { data_class: 'nope' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_input',
    );
  });
});
