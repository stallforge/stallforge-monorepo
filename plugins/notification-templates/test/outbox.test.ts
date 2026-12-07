import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { fakeOf, type Host, outboxDetail, queueMail, withStack } from './helpers.ts';

async function deliver(host: Host) {
  return host.runJob('notification-templates', 'deliver-outbox');
}

describe('notification-templates delivery and housekeeping', () => {
  test('delivery success sends exact handoff keys and redacts the stored token', async () => {
    await withStack({}, async (host) => {
      const token = 'abcdefghijklmnop';
      const queued = await queueMail(host, {
        event_name: 'customer.password_reset_requested',
        recipient_email: 'buyer@example.test',
        vars: { reset_url: `https://example.test/r/${token}`, ttl_minutes: '30' },
        redactable_fields: ['reset_url'],
        idempotency_key: 'send-ok',
      });
      await deliver(host);
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'sent');
      const serialized = JSON.stringify(detail.body);
      assert.equal(serialized.includes(token), false);
      assert.equal(serialized.includes('https://example.test/r/'), false);
      assert.ok(serialized.includes('[removed]'));

      const calls = (await host.callHandler('email-stub', 'countCalls', {})) as {
        count: number;
        items: Array<Record<string, unknown>>;
      };
      assert.equal(calls.count, 1);
      assert.deepEqual(JSON.parse(String(calls.items[0].keys)), ['body_html', 'body_text', 'channel', 'subject', 'to']);
      assert.equal(calls.items[0].channel, 'email');
    });
  });

  test('null-body rows are never sent and stay pending', async () => {
    await withStack({}, async (host) => {
      const fake = fakeOf(host);
      const seeded = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'null-seed',
      });
      await fake.invoke('notification-templates', 'data.delete', [
        { table: 'notification_outbox', id: seeded.outbox_id },
      ]);
      for (const row of (
        await fake.invoke('notification-templates', 'data.list', [{ table: 'notification_templates', limit: 50 }])
      ).items) {
        await fake.invoke('notification-templates', 'data.delete', [{ table: 'notification_templates', id: row.id }]);
      }
      const missing = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'null-body',
      });
      assert.equal(missing.body_null, true);
      await deliver(host);
      const detail = await outboxDetail(host, missing.outbox_id);
      assert.equal(detail.body.status, 'pending');
      assert.equal(detail.body.body_null, true);
      const calls = (await host.callHandler('email-stub', 'countCalls', {})) as { count: number };
      assert.equal(calls.count, 0);
    });
  });

  test('failed provider retries until max_attempts with retry_base_seconds 0', async () => {
    await withStack({}, async (host) => {
      host.setSetting('email-stub', 'mode', 'fail');
      host.setSetting('notification-templates', 'max_attempts', 3);
      host.setSetting('notification-templates', 'retry_base_seconds', 0);
      const queued = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'fail-retry',
      });
      for (let i = 0; i < 5; i += 1) await deliver(host);
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'failed');
      assert.equal(detail.body.attempt, 3);
      const calls = (await host.callHandler('email-stub', 'countCalls', {})) as { count: number };
      assert.equal(calls.count, 3);
    });
  });

  test('not_configured leaves the row pending without using an attempt', async () => {
    await withStack({}, async (host) => {
      host.setSetting('email-stub', 'mode', 'throw_unconfigured');
      const queued = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'unconfigured',
      });
      await deliver(host);
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'pending');
      assert.equal(detail.body.attempt, 0);
      assert.equal(detail.body.error, 'not_configured');
    });
  });

  test('bad_input fails the row after one call', async () => {
    await withStack({}, async (host) => {
      host.setSetting('email-stub', 'mode', 'bad_input');
      const queued = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'bad-input',
      });
      await deliver(host);
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'failed');
      assert.equal(detail.body.error, 'bad_input');
      assert.equal(detail.body.attempt, 1);
      const calls = (await host.callHandler('email-stub', 'countCalls', {})) as { count: number };
      assert.equal(calls.count, 1);
    });
  });

  test('unavailable and rate_limited retry until max_attempts', async () => {
    for (const mode of ['unavailable', 'rate_limited'] as const) {
      await withStack({}, async (host) => {
        host.setSetting('email-stub', 'mode', mode);
        host.setSetting('notification-templates', 'max_attempts', 2);
        host.setSetting('notification-templates', 'retry_base_seconds', 0);
        const queued = await queueMail(host, {
          event_name: 'order.placed',
          recipient_email: 'buyer@example.test',
          vars: { order_number: '1', total_display: '1' },
          idempotency_key: `mode-${mode}`,
        });
        await deliver(host);
        await deliver(host);
        await deliver(host);
        const detail = await outboxDetail(host, queued.outbox_id);
        assert.equal(detail.body.status, 'failed');
        assert.equal(detail.body.error, mode);
        const calls = (await host.callHandler('email-stub', 'countCalls', {})) as { count: number };
        assert.equal(calls.count, 2);
      });
    }
  });

  test('expired redact_after rows are never sent and are redacted', async () => {
    await withStack({ email: false }, async (host) => {
      const token = 'secret-token-value';
      const queued = await queueMail(host, {
        event_name: 'customer.password_reset_requested',
        recipient_email: 'buyer@example.test',
        vars: { reset_url: `https://example.test/${token}`, ttl_minutes: '30' },
        redactable_fields: ['reset_url'],
        redact_after: new Date(Date.now() + 60_000).toISOString(),
        idempotency_key: 'expire-1',
      });
      const fake = fakeOf(host);
      await fake.invoke('notification-templates', 'data.update', [
        {
          table: 'notification_outbox',
          id: queued.outbox_id,
          expected_version: 1,
          patch: { redact_after: new Date(Date.now() - 1000).toISOString() },
        },
      ]);
      await deliver(host);
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'expired');
      assert.equal(JSON.stringify(detail.body).includes(token), false);
      assert.ok(JSON.stringify(detail.body).includes('[removed]'));
    });
  });

  test('redact job redacts unsent rows at the deadline', async () => {
    await withStack({ email: false }, async (host) => {
      const token = 'redact-job-token';
      const queued = await queueMail(host, {
        event_name: 'customer.password_reset_requested',
        recipient_email: 'buyer@example.test',
        vars: { reset_url: `https://example.test/${token}`, ttl_minutes: '30' },
        redactable_fields: ['reset_url'],
        redact_after: new Date(Date.now() + 60_000).toISOString(),
        idempotency_key: 'redact-job',
      });
      const fake = fakeOf(host);
      await fake.invoke('notification-templates', 'data.update', [
        {
          table: 'notification_outbox',
          id: queued.outbox_id,
          expected_version: 1,
          patch: { redact_after: new Date(Date.now() - 1000).toISOString() },
        },
      ]);
      await host.runJob('notification-templates', 'redact-outbox');
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'expired');
      assert.equal(JSON.stringify(detail.body).includes(token), false);
      assert.ok(JSON.stringify(detail.body).includes('[removed]'));
    });
  });

  test('prune job deletes terminal rows past prune_after and keeps live pending bodies', async () => {
    await withStack({}, async (host) => {
      host.setSetting('notification-templates', 'outbox_retention_days', 0);
      const keep = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: 'keep', total_display: '1' },
        idempotency_key: 'prune-keep',
      });
      const fake = fakeOf(host);
      await fake.invoke('notification-templates', 'data.update', [
        {
          table: 'notification_outbox',
          id: keep.outbox_id,
          expected_version: 1,
          patch: { next_attempt_at: new Date(Date.now() + 3_600_000).toISOString() },
        },
      ]);
      const drop = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: 'drop', total_display: '1' },
        idempotency_key: 'prune-drop',
      });
      await deliver(host);
      const dropDetail = await outboxDetail(host, drop.outbox_id);
      assert.equal(dropDetail.body.status, 'sent');
      await host.runJob('notification-templates', 'prune-outbox');
      const keepAfter = await outboxDetail(host, keep.outbox_id);
      assert.equal(keepAfter.status, 200);
      assert.equal(keepAfter.body.status, 'pending');
      const dropAfter = await outboxDetail(host, drop.outbox_id);
      assert.equal(dropAfter.status, 404);
    });
  });

  test('erasure anonymizes customer rows and is safe to repeat', async () => {
    await withStack({ email: false }, async (host) => {
      const a1 = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'one@example.test',
        vars: { order_number: '1', total_display: '1' },
        customer_id: 'c1',
        idempotency_key: 'erase-a1',
      });
      const a2 = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'two@example.test',
        vars: { order_number: '2', total_display: '1' },
        customer_id: 'c1',
        idempotency_key: 'erase-a2',
      });
      const b1 = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'other@example.test',
        vars: { order_number: '3', total_display: '1' },
        customer_id: 'c2',
        idempotency_key: 'erase-b1',
      });

      await host.emitExternal('privacy.erasure_requested', { request_id: 'r1', customer_id: 'c1' });
      const d1 = await outboxDetail(host, a1.outbox_id);
      const d2 = await outboxDetail(host, a2.outbox_id);
      const d3 = await outboxDetail(host, b1.outbox_id);
      assert.equal(d1.body.recipient_email, 'anonymized-c1@anonymized.invalid');
      assert.equal(d1.body.status, 'canceled');
      assert.equal(d1.body.body_text, null);
      assert.equal(d2.body.recipient_email, 'anonymized-c1@anonymized.invalid');
      assert.equal(d3.body.recipient_email, 'other@example.test');
      assert.equal(d3.body.status, 'pending');

      const before = JSON.stringify([d1.body, d2.body]);
      await host.emitExternal('privacy.erasure_requested', { request_id: 'r2', customer_id: 'c1' });
      const again1 = await outboxDetail(host, a1.outbox_id);
      const again2 = await outboxDetail(host, a2.outbox_id);
      assert.equal(JSON.stringify([again1.body, again2.body]), before);

      const completions = host.emitted().filter((event) => event.name === 'privacy.erasure_completed');
      assert.equal(completions.length, 2);
      assert.deepEqual(completions[0].payload, { request_id: 'r1', plugin: 'notification-templates' });
      assert.deepEqual(completions[1].payload, { request_id: 'r2', plugin: 'notification-templates' });
    });
  });

  test('guest erasure matches recipient_hash from mixed-case email', async () => {
    await withStack({ email: false }, async (host) => {
      const email = ' Guest@Example.Test ';
      const normalized = 'guest@example.test';
      const hash = createHash('sha256').update(normalized).digest('hex');
      const g1 = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: email,
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'guest-1',
      });
      const g2 = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: email,
        vars: { order_number: '2', total_display: '1' },
        idempotency_key: 'guest-2',
      });
      const other = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'other@example.test',
        vars: { order_number: '3', total_display: '1' },
        idempotency_key: 'guest-other',
      });

      const fake = fakeOf(host);
      for (const id of [g1.outbox_id, g2.outbox_id]) {
        const row = await fake.invoke('notification-templates', 'data.get', [{ table: 'notification_outbox', id }]);
        assert.equal(row.recipient_hash, hash);
      }

      await host.emitExternal('privacy.erasure_requested', {
        request_id: 'rg1',
        customer_id: 'none-1',
        email_hash: hash,
      });
      const d1 = await outboxDetail(host, g1.outbox_id);
      const d2 = await outboxDetail(host, g2.outbox_id);
      const d3 = await outboxDetail(host, other.outbox_id);
      assert.equal(d1.body.recipient_email, 'anonymized-none-1@anonymized.invalid');
      assert.equal(d1.body.recipient_hash ?? null, null);
      assert.equal(d1.body.status, 'canceled');
      assert.equal(d2.body.status, 'canceled');
      assert.equal(d3.body.recipient_email, 'other@example.test');

      const before = JSON.stringify([d1.body, d2.body]);
      await host.emitExternal('privacy.erasure_requested', {
        request_id: 'rg2',
        customer_id: 'none-1',
        email_hash: hash,
      });
      const again = await outboxDetail(host, g1.outbox_id);
      assert.equal(
        JSON.stringify([(await outboxDetail(host, g1.outbox_id)).body, (await outboxDetail(host, g2.outbox_id)).body]),
        before,
      );
      void again;

      const completions = host.emitted().filter((event) => event.name === 'privacy.erasure_completed');
      assert.equal(completions.length, 2);

      await assert.rejects(
        () =>
          host.callHandler('notification-templates', 'onErasureRequested', {
            request_id: 'bad',
            customer_id: 'c1',
            email_hash: 'not-hex',
          }),
        (err: { code?: string }) => err.code === 'bad_input',
      );
    });
  });

  test('channel routing prefers the email provider over notification-local feed', async () => {
    await withStack({ local: true }, async (host) => {
      const queued = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'route-email',
      });
      await deliver(host);
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'sent');
      const calls = (await host.callHandler('email-stub', 'countCalls', {})) as { count: number };
      assert.equal(calls.count, 1);
      const feed = await host.callRoute('notification-local', {
        method: 'GET',
        path: '/feed',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.equal((feed.body as { items: unknown[] }).items.length, 0);
    });
  });

  test('no provider leaves the row pending with not_found and no attempt used', async () => {
    await withStack({ email: false }, async (host) => {
      const queued = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'buyer@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'no-provider',
      });
      await deliver(host);
      const detail = await outboxDetail(host, queued.outbox_id);
      assert.equal(detail.body.status, 'pending');
      assert.equal(detail.body.attempt, 0);
      assert.equal(detail.body.error, 'not_found');
    });
  });

  test('two stores never see each other outbox rows', async () => {
    await withStack({ email: false }, async (host) => {
      const fake = fakeOf(host);
      fake.setScope({ tenant: 't1', store: 's1' });
      const one = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'one@example.test',
        vars: { order_number: '1', total_display: '1' },
        idempotency_key: 'scope-1',
      });
      fake.setScope({ tenant: 't2', store: 's2' });
      const two = await queueMail(host, {
        event_name: 'order.placed',
        recipient_email: 'two@example.test',
        vars: { order_number: '2', total_display: '1' },
        idempotency_key: 'scope-2',
      });
      const list2 = await host.callRoute('notification-templates', {
        method: 'GET',
        path: '/notification-outbox',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.deepEqual(
        (list2.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
        [two.outbox_id],
      );
      const missing = await outboxDetail(host, one.outbox_id);
      assert.equal(missing.status, 404);
    });
  });
});
