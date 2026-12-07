import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { baseManifest, makePluginDir } from '#sdk/testkit';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginManifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')) as {
  events: { subscribes: string[]; emits?: string[] };
};

type AuditEntry = { plugin: string; action: string; outcome: string; details: unknown };
type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => AuditEntry[];
  emitExternal: (name: string, payload?: unknown) => Promise<{ delivered: number }>;
  runJob: (plugin: string, id: string) => Promise<unknown>;
};
type FakeHost = {
  invoke: (plugin: string, method: string, args: unknown[]) => Promise<Record<string, any>>;
  setScope: (scope: { tenant: string; store: string }) => void;
};

function fakeOf(host: Host): FakeHost {
  return (host as unknown as { host: FakeHost }).host;
}

const ORDERS_ENTRY = `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async getOrderNotificationView(input) {
    const id = input?.order_id;
    if (id !== 'o1') {
      const err = new Error('not found');
      err.code = 'not_found';
      throw err;
    }
    return {
      order: {
        id: 'o1',
        number: '1001',
        email: 'buyer@example.test',
        customer_id: 'c1',
        currency: 'INR',
        total: '123450',
        placed_at: '2026-01-01T00:00:00.000Z',
      },
    };
  },
};
`;

const CUSTOMERS_ENTRY = `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async findByEmail(input) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (email === 'buyer@example.test') {
      return { customer: { id: 'c1', email } };
    }
    return { customer: null };
  },
};
`;

function ordersStubDir() {
  return makePluginDir({
    manifest: baseManifest({
      name: 'orders',
      version: '0.2.0',
      type: 'orders',
      entry: 'index.mjs',
      capabilities: [],
      services: [{ name: 'get_order_notification_view', handler: 'getOrderNotificationView' }],
    }),
    files: { 'index.mjs': ORDERS_ENTRY },
  });
}

function customersStubDir() {
  return makePluginDir({
    manifest: baseManifest({
      name: 'customers',
      version: '0.2.0',
      type: 'customers',
      entry: 'index.mjs',
      capabilities: [],
      services: [{ name: 'find_by_email', handler: 'findByEmail' }],
    }),
    files: { 'index.mjs': CUSTOMERS_ENTRY },
  });
}

async function withPlugin(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create()) as Host;
  try {
    for (const dir of [ordersStubDir(), customersStubDir(), pluginDir]) {
      const loaded = await host.load(dir);
      assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    }
    await run(host);
  } finally {
    await host.close();
  }
}

describe('notification-templates queue path', () => {
  test('order.placed queues one outbox row with rendered escaped bodies', async () => {
    await withPlugin(async (host) => {
      const delivery = await host.emitExternal('order.placed', { order_id: 'o1' });
      assert.equal(delivery.delivered, 1);

      const list = await host.callRoute('notification-templates', {
        method: 'GET',
        path: '/notification-outbox',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.equal(list.status, 200);
      const items = (list.body as { items: Array<Record<string, unknown>> }).items;
      assert.equal(items.length, 1);
      assert.equal(items[0].event_name, 'order.placed');
      assert.equal(items[0].recipient_email, 'buyer@example.test');
      assert.equal(items[0].body_null, false);
      assert.equal(items[0].body_html, undefined);
      assert.equal(items[0].body_text, undefined);

      const detail = await host.callRoute('notification-templates', {
        method: 'GET',
        path: `/notification-outbox/${items[0].id}`,
        params: { id: String(items[0].id) },
        query: {},
        headers: {},
        body: null,
      });
      assert.equal(detail.status, 200);
      const row = detail.body as Record<string, unknown>;
      assert.equal(row.subject, 'Your order 1001 is confirmed');
      assert.match(String(row.body_text), /1001/);
      assert.match(String(row.body_text), /1234\.50 INR/);
      assert.match(String(row.body_html), /1001/);
    });
  });

  test('the same order.placed event is idempotent', async () => {
    await withPlugin(async (host) => {
      await host.emitExternal('order.placed', { order_id: 'o1' });
      await host.emitExternal('order.placed', { order_id: 'o1' });
      const list = await host.callRoute('notification-templates', {
        method: 'GET',
        path: '/notification-outbox',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.equal((list.body as { items: unknown[] }).items.length, 1);
    });
  });

  test('defaults seed once per store and stay deleted when removed', async () => {
    await withPlugin(async (host) => {
      await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1.00 INR' },
      });

      const templates = await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'customer.registered',
        recipient_email: 'buyer@example.test',
        vars: { first_name: 'Ada' },
      });
      assert.equal((templates as { queued: boolean }).queued, true);

      const listed = await host.callHandler('notification-templates', 'listOutbox', {
        query: {},
        params: {},
        headers: {},
        body: null,
      });
      // force a second seed attempt through another queue
      await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '2', total_display: '2.00 INR' },
        idempotency_key: 'seed-check-2',
      });

      // Read templates via data through a second queue after deleting one default
      const fake = fakeOf(host);
      // Use callHandler path: delete a template row via data by calling a small inline through queue after manual delete
      // Delete via plugin data: call through the loaded plugin's sdk is not exposed; use list via re-queue after delete through host.invoke
      const rows = await fake.invoke('notification-templates', 'data.list', [
        { table: 'notification_templates', limit: 50 },
      ]);
      assert.equal(rows.items.length, 5);

      const welcome = rows.items.find((row: { event_name: string }) => row.event_name === 'customer.registered');
      assert.ok(welcome);
      await fake.invoke('notification-templates', 'data.delete', [{ table: 'notification_templates', id: welcome.id }]);

      await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '3', total_display: '3.00 INR' },
        idempotency_key: 'seed-check-3',
      });
      const after = await fake.invoke('notification-templates', 'data.list', [
        { table: 'notification_templates', limit: 50 },
      ]);
      assert.equal(after.items.length, 4);
      assert.equal(
        after.items.some((row: { event_name: string }) => row.event_name === 'customer.registered'),
        false,
      );

      fakeOf(host).setScope({ tenant: 't2', store: 's2' });
      await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'order.placed',
        recipient_email: 'other@example.test',
        vars: { order_number: '9', total_display: '9.00 INR' },
      });
      const otherStore = await fake.invoke('notification-templates', 'data.list', [
        { table: 'notification_templates', limit: 50 },
      ]);
      assert.equal(otherStore.items.length, 5);
      void listed;
    });
  });

  test('locale chain prefers requested then store default then en, else null body', async () => {
    await withPlugin(async (host) => {
      host.setSetting('notification-templates', 'default_locale', 'de');
      const fake = fakeOf(host);

      // Seed happens on first queue; then replace templates: keep de and en for order.placed only
      await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        locale: 'en',
        vars: { order_number: 'seed', total_display: '1 INR' },
        idempotency_key: 'locale-seed',
      });

      const all = await fake.invoke('notification-templates', 'data.list', [
        { table: 'notification_templates', limit: 50 },
      ]);
      for (const row of all.items) {
        await fake.invoke('notification-templates', 'data.delete', [{ table: 'notification_templates', id: row.id }]);
      }
      await fake.invoke('notification-templates', 'data.insert', [
        {
          table: 'notification_templates',
          row: {
            locale: 'de',
            event_name: 'order.placed',
            subject: 'DE {{order_number}}',
            body_html: '<p>DE {{order_number}}</p>',
            body_text: 'DE {{order_number}}',
            is_default: false,
          },
        },
      ]);
      await fake.invoke('notification-templates', 'data.insert', [
        {
          table: 'notification_templates',
          row: {
            locale: 'en',
            event_name: 'order.placed',
            subject: 'EN {{order_number}}',
            body_html: '<p>EN {{order_number}}</p>',
            body_text: 'EN {{order_number}}',
            is_default: false,
          },
        },
      ]);

      const queued = (await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        locale: 'fr',
        vars: { order_number: '42', total_display: '1 INR' },
        idempotency_key: 'locale-fr',
      })) as { outbox_id: string; body_null: boolean };
      assert.equal(queued.body_null, false);
      const detail = await host.callRoute('notification-templates', {
        method: 'GET',
        path: `/notification-outbox/${queued.outbox_id}`,
        params: { id: queued.outbox_id },
        query: {},
        headers: {},
        body: null,
      });
      assert.equal((detail.body as { subject: string }).subject, 'DE 42');

      for (const row of (
        await fake.invoke('notification-templates', 'data.list', [{ table: 'notification_templates', limit: 50 }])
      ).items) {
        await fake.invoke('notification-templates', 'data.delete', [{ table: 'notification_templates', id: row.id }]);
      }

      const missing = (await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        locale: 'fr',
        vars: { order_number: '99', total_display: '1 INR' },
        idempotency_key: 'locale-miss',
      })) as { outbox_id: string; body_null: boolean };
      assert.equal(missing.body_null, true);
      const missDetail = await host.callRoute('notification-templates', {
        method: 'GET',
        path: `/notification-outbox/${missing.outbox_id}`,
        params: { id: missing.outbox_id },
        query: {},
        headers: {},
        body: null,
      });
      const missRow = missDetail.body as Record<string, unknown>;
      assert.equal(missRow.body_null, true);
      assert.equal(missRow.warning, 'template_not_found');
      assert.equal(missRow.status, 'pending');
      assert.equal(missRow.subject, null);

      const audits = host.audit().filter((entry) => entry.action === 'notification.template_missing');
      assert.equal(audits.length, 1);
    });
  });

  test('queue_notification validates email, redactable fields and redact_after', async () => {
    await withPlugin(async (host) => {
      await assert.rejects(
        () =>
          host.callHandler('notification-templates', 'queueNotificationService', {
            event_name: 'order.placed',
            recipient_email: 'not-an-email',
            vars: { order_number: '1', total_display: '1' },
          }),
        (err: { code?: string }) => err.code === 'bad_input',
      );

      await assert.rejects(
        () =>
          host.callHandler('notification-templates', 'queueNotificationService', {
            event_name: 'order.placed',
            recipient_email: 'buyer@example.test',
            vars: { order_number: '1', total_display: '1', token: 'abcdefgh' },
            redactable_fields: ['missing'],
          }),
        (err: { code?: string }) => err.code === 'bad_input',
      );

      await assert.rejects(
        () =>
          host.callHandler('notification-templates', 'queueNotificationService', {
            event_name: 'order.placed',
            recipient_email: 'buyer@example.test',
            vars: { order_number: '1', total_display: '1', token: 'short' },
            redactable_fields: ['token'],
          }),
        (err: { code?: string }) => err.code === 'bad_input',
      );

      await assert.rejects(
        () =>
          host.callHandler('notification-templates', 'queueNotificationService', {
            event_name: 'order.placed',
            recipient_email: 'buyer@example.test',
            vars: { order_number: '1', total_display: '1' },
            redact_after: new Date(Date.now() + 60_000).toISOString(),
          }),
        (err: { code?: string }) => err.code === 'bad_input',
      );
    });
  });

  test('redact_values stores escaped secrets and never puts the plain value in warning or error', async () => {
    await withPlugin(async (host) => {
      const secret = 'super-secret-token';
      const queued = (await host.callHandler('notification-templates', 'queueNotificationService', {
        event_name: 'customer.password_reset_requested',
        recipient_email: 'buyer@example.test',
        vars: { reset_url: `https://example.test/reset/${secret}`, ttl_minutes: '30' },
        redactable_fields: ['reset_url'],
        idempotency_key: 'redact-1',
      })) as { outbox_id: string };

      const fake = fakeOf(host);
      const row = await fake.invoke('notification-templates', 'data.get', [
        { table: 'notification_outbox', id: queued.outbox_id },
      ]);
      assert.ok(Array.isArray(row.redact_values));
      assert.equal(row.redact_values[0], `https://example.test/reset/${secret}`);
      assert.equal(row.warning, null);
      assert.equal(row.error, null);
      assert.equal(JSON.stringify({ warning: row.warning, error: row.error }).includes(secret), false);
    });
  });

  test('manifest does not subscribe to customer mail events', () => {
    assert.deepEqual(pluginManifest.events.subscribes, ['order.placed', 'order.shipped', 'privacy.erasure_requested']);
    assert.equal(pluginManifest.events.subscribes.includes('customer.registered'), false);
    assert.equal(pluginManifest.events.subscribes.includes('customer.email_verification_requested'), false);
    assert.equal(pluginManifest.events.subscribes.includes('customer.password_reset_requested'), false);
  });
});
