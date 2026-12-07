import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeOf, type Host, queueMail, withStack } from './helpers.ts';

const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
  query: Record<string, string> = {},
) =>
  host.callRoute('notification-templates', {
    method,
    path: pathName,
    params,
    query,
    headers: {},
    body,
  });

describe('notification-templates template routes', () => {
  test('list get upsert delete and preview templates', async () => {
    await withStack({ email: false }, async (host) => {
      const listed = await route(host, 'GET', '/notification-templates');
      assert.equal(listed.status, 200);
      assert.equal((listed.body as { items: unknown[] }).items.length, 5);

      const got = await route(
        host,
        'GET',
        '/notification-templates/order.placed',
        null,
        { event_name: 'order.placed' },
        { locale: 'en' },
      );
      assert.equal(got.status, 200);
      assert.equal((got.body as { event_name: string }).event_name, 'order.placed');

      const created = await route(
        host,
        'PUT',
        '/notification-templates/custom.event',
        {
          locale: 'en',
          subject: 'Hello {{name}}',
          body_html: '<p>{{name}}</p>',
          body_text: 'Hello {{name}}',
        },
        { event_name: 'custom.event' },
      );
      assert.equal(created.status, 201);

      const updated = await route(
        host,
        'PUT',
        '/notification-templates/custom.event',
        {
          locale: 'en',
          subject: 'Hi {{name}}',
          body_html: '<p>{{name}}</p>',
          body_text: 'Hi {{name}}',
          expected_version: (created.body as { version: number }).version,
        },
        { event_name: 'custom.event' },
      );
      assert.equal(updated.status, 200);
      assert.equal((updated.body as { subject: string }).subject, 'Hi {{name}}');

      const stale = await route(
        host,
        'PUT',
        '/notification-templates/custom.event',
        {
          locale: 'en',
          subject: 'Nope {{name}}',
          body_html: '<p>{{name}}</p>',
          body_text: 'Nope {{name}}',
          expected_version: 1,
        },
        { event_name: 'custom.event' },
      );
      assert.equal(stale.status, 409);

      const raw = await route(
        host,
        'PUT',
        '/notification-templates/custom.event',
        {
          locale: 'en',
          subject: 'Bad {{{name}}}',
          body_html: '<p>{{name}}</p>',
          body_text: 'Bad {{name}}',
        },
        { event_name: 'custom.event' },
      );
      assert.equal(raw.status, 400);

      const unclosed = await route(
        host,
        'PUT',
        '/notification-templates/custom.event',
        {
          locale: 'en',
          subject: 'Bad {{name',
          body_html: '<p>{{name}}</p>',
          body_text: 'Bad {{name}}',
        },
        { event_name: 'custom.event' },
      );
      assert.equal(unclosed.status, 400);

      const unknownKey = await route(
        host,
        'PUT',
        '/notification-templates/custom.event',
        {
          locale: 'en',
          subject: 'Ok {{name}}',
          body_html: '<p>{{name}}</p>',
          body_text: 'Ok {{name}}',
          extra: true,
        },
        { event_name: 'custom.event' },
      );
      assert.equal(unknownKey.status, 400);

      const preview = await route(
        host,
        'POST',
        '/notification-templates/order.placed/preview',
        { locale: 'en', vars: { order_number: '<b>x</b>' } },
        { event_name: 'order.placed' },
      );
      assert.equal(preview.status, 200);
      const previewBody = preview.body as {
        subject: string;
        body_html: string;
        body_text: string;
        engine: string;
      };
      assert.match(previewBody.subject, /&lt;b&gt;x&lt;\/b&gt;/);
      assert.match(previewBody.body_html, /&lt;b&gt;x&lt;\/b&gt;/);
      assert.equal(previewBody.engine, 'builtin');

      const before = await route(host, 'GET', '/notification-outbox');
      const beforeCount = (before.body as { items: unknown[] }).items.length;
      await route(
        host,
        'POST',
        '/notification-templates/order.placed/preview',
        { locale: 'en' },
        { event_name: 'order.placed' },
      );
      const after = await route(host, 'GET', '/notification-outbox');
      assert.equal((after.body as { items: unknown[] }).items.length, beforeCount);

      const deleted = await route(
        host,
        'DELETE',
        '/notification-templates/custom.event',
        null,
        { event_name: 'custom.event' },
        { locale: 'en' },
      );
      assert.equal(deleted.status, 200);
      assert.deepEqual(deleted.body, { deleted: true });
    });
  });

  test('template engine slot path and builtin fallback', async () => {
    await withStack({ email: false, engine: 'ok' }, async (host) => {
      host.setSetting('notification-templates', 'template_engine', 'slot');
      const preview = await route(
        host,
        'POST',
        '/notification-templates/order.placed/preview',
        { locale: 'en' },
        { event_name: 'order.placed' },
      );
      assert.equal(preview.status, 200);
      assert.equal((preview.body as { engine: string }).engine, 'slot');
      assert.match((preview.body as { subject: string }).subject, /^SLOT:/);
    });

    await withStack({ email: false, engine: 'fail' }, async (host) => {
      host.setSetting('notification-templates', 'template_engine', 'slot');
      const queued = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '42', total_display: '1.00 INR' },
        idempotency_key: 'engine-fallback',
      });
      const fake = fakeOf(host);
      const row = await fake.invoke('notification-templates', 'data.get', [
        { table: 'notification_outbox', id: queued.outbox_id },
      ]);
      assert.equal(row.warning, 'engine_fallback');
      assert.match(String(row.subject), /42/);
    });
  });
});
