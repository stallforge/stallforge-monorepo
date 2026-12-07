import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { baseManifest, makePluginDir } from '#sdk/testkit';
import { createFakeResend, FAKE } from './support/fake-resend.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const sibling = (name: string) => path.resolve(here, '../..', name);
const LINK = 'https://shop.example/reset?token=abcdef1234567890';

const stub = (name: string, extra: Record<string, unknown>, body: string) =>
  makePluginDir({
    manifest: baseManifest({ name, version: '0.2.0', entry: 'index.mjs', ...extra }),
    files: {
      'index.mjs': `export default { async activate() {}, async dispose() {} };\nexport const handlers = {\n${body}\n};`,
    },
  });

const ordersDir = stub(
  'orders',
  { services: [{ name: 'get_order_notification_view', handler: 'view' }] },
  "  async view() { return { order: { id: 'o1', number: '1001', email: 'buyer@example.test', customer_id: null, currency: 'INR', total: '125000', placed_at: '2026-01-01T00:00:00.000Z' } }; },",
);
const customersDir = stub(
  'customers',
  { services: [{ name: 'find_by_email', handler: 'find' }] },
  '  async find() { return { customer: null }; },',
);
const callerDir = stub(
  'caller',
  {
    capabilities: ['plugins:call'],
    dependencies: [{ plugin: 'notification-templates', range: '^0.1.0' }],
  },
  [
    '  async queue(_input, ctx) {',
    "    return ctx.sdk.plugins.call({ plugin: 'notification-templates', service: 'queue_notification', input: {",
    "      event_name: 'customer.password_reset_requested', recipient_email: 'buyer@example.test', customer_id: 'c1',",
    `      vars: { reset_url: '${LINK}', ttl_minutes: 30 }, redactable_fields: ['reset_url'] } });`,
    '  },',
  ].join('\n'),
);

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  emitExternal: (name: string, payload?: unknown) => Promise<unknown>;
  runJob: (plugin: string, id: string) => Promise<unknown>;
};

async function open() {
  const fake = createFakeResend();
  const host = (await createTestkitAdapter().create({
    network: { fetchImpl: fake.fetchImpl },
  })) as Host;
  for (const dir of [
    sibling('notification-local'),
    ordersDir,
    customersDir,
    path.resolve(here, '..'),
    sibling('notification-templates'),
    callerDir,
  ]) {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  }
  host.setSetting('email-resend', 'from_address', FAKE.from);
  host.setSecret('email-resend', 'api_key', FAKE.apiKey);
  return { fake, host };
}

const get = (host: Host, plugin: string, p: string) =>
  host.callRoute(plugin, { method: 'GET', path: p, params: {}, query: {}, headers: {}, body: null });

const outbox = async (host: Host) =>
  (
    (await get(host, 'notification-templates', '/notification-outbox')).body as {
      items: Array<Record<string, unknown>>;
    }
  ).items;

const outboxDetail = async (host: Host, id: string) =>
  (await get(host, 'notification-templates', `/notification-outbox/${id}`)).body as Record<string, unknown>;

test('an order confirmation leaves through the provider and not through the local feed', async () => {
  const { fake, host } = await open();
  try {
    await host.emitExternal('order.placed', { order_id: 'o1' });
    await host.runJob('notification-templates', 'deliver-outbox');
    assert.equal(fake.requests.length, 1);
    const sent = JSON.parse(fake.requests[0]?.body ?? '') as Record<string, unknown>;
    assert.equal(sent.from, FAKE.from);
    assert.deepEqual(sent.to, ['buyer@example.test']);
    assert.match(String(sent.subject), /1001/);
    assert.equal(typeof sent.text, 'string');
    assert.equal(typeof sent.html, 'string');
    assert.equal((await outbox(host))[0]?.status, 'sent');
    assert.deepEqual(((await get(host, 'notification-local', '/feed')).body as { items: unknown[] }).items, []);
  } finally {
    await host.close();
  }
});

test('a one-time link reaches the provider and is gone from the stored row', async () => {
  const { fake, host } = await open();
  try {
    await host.callHandler('caller', 'queue', {});
    await host.runJob('notification-templates', 'deliver-outbox');
    assert.equal(fake.requests.length, 1);
    assert.ok(String(JSON.parse(fake.requests[0]?.body ?? '').text).includes(LINK));
    const row = (await outbox(host))[0];
    assert.ok(row?.id);
    const stored = JSON.stringify(await outboxDetail(host, String(row.id)));
    assert.ok(!stored.includes(LINK) && !stored.includes(LINK.replaceAll('/', '\\/')));
  } finally {
    await host.close();
  }
});

const classes: Array<[number, string, number]> = [
  [422, 'failed', 1],
  [429, 'pending', 1],
  [401, 'pending', 0],
];

for (const [status, rowStatus, attempt] of classes) {
  test(`a provider ${status} leaves the outbox row ${rowStatus} with attempt ${attempt}`, async () => {
    const { fake, host } = await open();
    try {
      host.setSetting('notification-templates', 'retry_base_seconds', 0);
      await host.emitExternal('order.placed', { order_id: 'o1' });
      fake.fault('status', { status, body: {} });
      await host.runJob('notification-templates', 'deliver-outbox');
      assert.equal(fake.requests.length, 1);
      const row = (await outbox(host))[0];
      assert.equal(row?.status, rowStatus);
      assert.equal(row?.attempt, attempt);
    } finally {
      await host.close();
    }
  });
}
