import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { runSlotSuite } from '#sdk/slot-suites';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

type FeedMessage = {
  id: string;
  channel: string;
  to: string;
  subject: string | null;
  body_text: string;
  body_html: string | null;
  truncated: boolean;
  status: string;
  created_at: string;
};

type FeedResponse = {
  items: FeedMessage[];
  next_cursor: string | null;
};

async function withPlugin(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create({
    network: {
      fetchImpl: async () => {
        throw new Error('notification-local must not call the network');
      },
    },
  });
  try {
    const loaded = await host.load(pluginDir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

describe('notification-local provider', () => {
  test('describe lists feed, send records locally, and getStatus reads it back', async () => {
    await withPlugin(async (host) => {
      const described = (await host.callHandler('notification-local', 'describe', {})) as { channels: string[] };
      assert.deepEqual(described, { channels: ['feed'] });

      const sent = (await host.callHandler('notification-local', 'send', {
        channel: 'feed',
        to: 'buyer@example.test',
        subject: 'Order confirmed',
        body_text: 'Thank you for your order.',
        body_html: '<p>Thank you for your order.</p>',
      })) as { message_id: string; status: string };
      assert.equal(typeof sent.message_id, 'string');
      assert.ok(sent.message_id.length > 0);
      assert.ok(['queued', 'sent', 'delivered'].includes(sent.status));

      const status = (await host.callHandler('notification-local', 'getStatus', {
        message_id: sent.message_id,
      })) as { status: string; reason: string | null };
      assert.equal(status.status, sent.status);
      assert.equal(status.reason, null);

      await assert.rejects(
        () => host.callHandler('notification-local', 'getStatus', { message_id: 'missing-id' }),
        (err: { code?: string }) => err.code === 'not_found',
      );

      await assert.rejects(
        () =>
          host.callHandler('notification-local', 'send', {
            channel: 'feed',
            to: '',
            body_text: 'Empty recipient',
          }),
        (err: { code?: string }) => err.code === 'bad_input',
      );

      await assert.rejects(
        () =>
          host.callHandler('notification-local', 'send', {
            channel: 'email',
            to: 'buyer@example.test',
            body_text: 'Unsupported channel',
          }),
        (err: { code?: string }) => err.code === 'bad_input',
      );
    });
  });

  test('GET /feed returns newest first with cursor pagination, capped limit, and optional recipient filter', async () => {
    await withPlugin(async (host) => {
      const ids: string[] = [];
      for (let i = 1; i <= 5; i += 1) {
        const to = i % 2 === 0 ? 'even@example.test' : 'odd@example.test';
        const res = (await host.callHandler('notification-local', 'send', {
          channel: 'feed',
          to,
          subject: `Msg ${i}`,
          body_text: `Body ${i}`,
        })) as { message_id: string };
        ids.push(res.message_id);
      }

      const page1 = await host.callRoute('notification-local', {
        method: 'GET',
        path: '/feed',
        params: {},
        query: { limit: '2' },
        headers: {},
        body: null,
      });
      assert.equal(page1.status, 200);
      const b1 = page1.body as FeedResponse;
      assert.equal(b1.items.length, 2);
      assert.deepEqual(
        b1.items.map((item) => item.id),
        [ids[4], ids[3]],
      );
      assert.equal(b1.items[0].truncated, false);
      assert.ok(b1.next_cursor);

      const page2 = await host.callRoute('notification-local', {
        method: 'GET',
        path: '/feed',
        params: {},
        query: { limit: '2', cursor: b1.next_cursor },
        headers: {},
        body: null,
      });
      assert.equal(page2.status, 200);
      const b2 = page2.body as FeedResponse;
      assert.deepEqual(
        b2.items.map((item) => item.id),
        [ids[2], ids[1]],
      );
      assert.ok(b2.next_cursor);

      const page3 = await host.callRoute('notification-local', {
        method: 'GET',
        path: '/feed',
        params: {},
        query: { limit: '2', cursor: b2.next_cursor },
        headers: {},
        body: null,
      });
      assert.equal(page3.status, 200);
      const b3 = page3.body as FeedResponse;
      assert.deepEqual(
        b3.items.map((item) => item.id),
        [ids[0]],
      );
      assert.equal(b3.next_cursor, null);

      const filtered = await host.callRoute('notification-local', {
        method: 'GET',
        path: '/feed',
        params: {},
        query: { to: 'even@example.test', limit: '500' },
        headers: {},
        body: null,
      });
      assert.equal(filtered.status, 200);
      const bf = filtered.body as FeedResponse;
      assert.deepEqual(
        bf.items.map((item) => item.id),
        [ids[3], ids[1]],
      );
      assert.ok(bf.items.every((item) => item.to === 'even@example.test'));
    });
  });

  test('bodies over 16 KiB are truncated with truncated flag instead of failing', async () => {
    await withPlugin(async (host) => {
      const largeText = 'a'.repeat(20_000);
      const largeHtml = `<p>${'é'.repeat(12_000)}</p>`;
      const sent = (await host.callHandler('notification-local', 'send', {
        channel: 'feed',
        to: 'cap@example.test',
        subject: 'Large body',
        body_text: largeText,
        body_html: largeHtml,
      })) as { message_id: string };

      const feed = await host.callRoute('notification-local', {
        method: 'GET',
        path: '/feed',
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.equal(feed.status, 200);
      const items = (feed.body as FeedResponse).items;
      const item = items.find((row) => row.id === sent.message_id);
      assert.ok(item);
      assert.equal(item.truncated, true);
      assert.ok(Buffer.byteLength(item.body_text, 'utf8') <= 16_384);
      assert.ok(item.body_text.length > 0);
      assert.ok(item.body_html !== null && Buffer.byteLength(item.body_html, 'utf8') <= 16_384);
    });
  });

  test('two stores keep separate feeds and cannot read each other messages', async () => {
    await withPlugin(async (host) => {
      const fake = (host as unknown as { host: { setScope(scope: { tenant: string; store: string }): void } }).host;
      fake.setScope({ tenant: 't1', store: 's1' });
      const msg1 = (await host.callHandler('notification-local', 'send', {
        channel: 'feed',
        to: 'one@example.test',
        body_text: 'Store 1 only',
      })) as { message_id: string };

      fake.setScope({ tenant: 't2', store: 's2' });
      const msg2 = (await host.callHandler('notification-local', 'send', {
        channel: 'feed',
        to: 'two@example.test',
        body_text: 'Store 2 only',
      })) as { message_id: string };

      const feed2 = (
        await host.callRoute('notification-local', {
          method: 'GET',
          path: '/feed',
          params: {},
          query: {},
          headers: {},
          body: null,
        })
      ).body as FeedResponse;
      assert.deepEqual(
        feed2.items.map((item) => item.id),
        [msg2.message_id],
      );

      await assert.rejects(
        () => host.callHandler('notification-local', 'getStatus', { message_id: msg1.message_id }),
        (err: { code?: string }) => err.code === 'not_found',
      );

      fake.setScope({ tenant: 't1', store: 's1' });
      const feed1 = (
        await host.callRoute('notification-local', {
          method: 'GET',
          path: '/feed',
          params: {},
          query: {},
          headers: {},
          body: null,
        })
      ).body as FeedResponse;
      assert.deepEqual(
        feed1.items.map((item) => item.id),
        [msg1.message_id],
      );
    });
  });

  test('the notification slot suite passes against notification-local', async () => {
    const report = await runSlotSuite('notification', pluginDir, { allowRelative: true });
    const failed = report.results.filter((item) => item.status !== 'pass');
    assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
    assert.equal(report.ok, true);
    assert.ok(report.results.length > 0);
  });
});
