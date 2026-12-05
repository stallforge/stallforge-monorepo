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
  host.callHandler('payment-manual', handler, input);

test('createSession returns a session with client null; authorize accepts any token as authorized', async () => {
  await withHost(async (host) => {
    const session = (await call(host, 'createSession', {
      order_id: 'o1',
      amount: '1000',
      currency: 'USD',
      capture_method: 'automatic',
    })) as { session_id: string; status: string; client: null };
    assert.equal(typeof session.session_id, 'string');
    assert.ok(session.session_id.length > 0);
    assert.equal(session.status, 'created');
    assert.equal(session.client, null);

    const authorized = (await call(host, 'authorize', {
      session_id: session.session_id,
      token: 'anything',
    })) as { status: string; code: null; redirect_url: null };
    assert.equal(authorized.status, 'authorized');
    assert.equal(authorized.code, null);
    assert.equal(authorized.redirect_url, null);

    const viaPayload = (await call(host, 'createSession', {
      order_id: 'o2',
      amount: '500',
      currency: 'USD',
      capture_method: 'manual',
    })) as { session_id: string };
    const again = (await call(host, 'authorize', {
      session_id: viaPayload.session_id,
      provider_payload: { note: 'ignored' },
    })) as { status: string };
    assert.equal(again.status, 'authorized');
  });
});

test('capture of an authorized automatic session succeeds; unauthorized capture fails; void and refund keys work', async () => {
  await withHost(async (host) => {
    const session = (await call(host, 'createSession', {
      order_id: 'o3',
      amount: '1000',
      currency: 'USD',
      capture_method: 'automatic',
    })) as { session_id: string };

    await assert.rejects(
      () => call(host, 'capture', { session_id: session.session_id }),
      (error: { code?: string }) => error.code === 'bad_input',
    );

    await call(host, 'authorize', { session_id: session.session_id, token: 'tok' });
    const captured = (await call(host, 'capture', { session_id: session.session_id })) as {
      status: string;
      captured: string;
    };
    assert.equal(captured.status, 'captured');
    assert.equal(captured.captured, '1000');

    await assert.rejects(
      () => call(host, 'refund', { session_id: session.session_id, amount: '1001', refund_key: 'over' }),
      (error: { code?: string }) => error.code === 'refund_rejected',
    );

    const first = (await call(host, 'refund', {
      session_id: session.session_id,
      amount: '400',
      refund_key: 'rk1',
    })) as { status: string; refunded: string };
    assert.equal(first.refunded, '400');
    const second = (await call(host, 'refund', {
      session_id: session.session_id,
      amount: '999',
      refund_key: 'rk1',
    })) as { status: string; refunded: string };
    assert.equal(second.refunded, '400');
    assert.equal(second.status, first.status);

    const voidable = (await call(host, 'createSession', {
      order_id: 'o4',
      amount: '700',
      currency: 'USD',
      capture_method: 'manual',
    })) as { session_id: string };
    await call(host, 'authorize', { session_id: voidable.session_id, token: 'tok' });
    const voided = (await call(host, 'voidPayment', { session_id: voidable.session_id })) as { status: string };
    assert.equal(voided.status, 'canceled');
  });
});

test('handleWebhook answers 200 with an empty acknowledgement', async () => {
  await withHost(async (host) => {
    const answer = await host.deliverWebhook('payment-manual', 'provider', {
      headers: {},
      body: 'ignored',
    });
    assert.equal(answer.status, 200);
    assert.equal(answer.body_text, '');
  });
});

test('the payment slot suite passes against this plugin', async () => {
  const report = await runSlotSuite('payment', dir);
  const failed = report.results.filter((item) => item.status !== 'pass');
  assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  assert.equal(report.ok, true);
  assert.ok(report.results.length > 0);
});
