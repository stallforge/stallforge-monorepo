import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { undoPayment } from '../src/undo.ts';
import { type Stub, stubCtx } from './support/stub-ctx.ts';

const input = {
  attempt_id: 'att-1',
  tender: 0,
  provider: 'p',
  session_id: 'ps_1',
  amount: '1000',
  key: 'att-1:0',
};

function authorized(): Stub {
  const s = stubCtx();
  s.provider.status = 'authorized';
  s.provider.amount = '1000';
  return s;
}

const undoRows = async (s: Stub) => (await s.rows('payments')).filter((row) => String(row.op_key).startsWith('undo-'));
const inputOf = (s: Stub, handler: string) => (s.slotCalls(handler)[0]?.input ?? {}) as Record<string, unknown>;
const providerEffects = (s: Stub) =>
  s.calls.filter((call) => call.kind === 'slot' && ['voidPayment', 'capture', 'refund'].includes(call.name));

describe('undoPayment', () => {
  test('voids when the provider supports it and touches nothing else', async () => {
    const s = authorized();
    assert.deepEqual(await undoPayment(s.sdk, input), { outcome: 'voided', step: null });
    assert.equal(s.slotCalls('voidPayment').length, 1);
    assert.equal(s.slotCalls('capture').length, 0);
    assert.equal(s.slotCalls('refund').length, 0);
    const rows = await undoRows(s);
    assert.deepEqual(
      rows.map((row) => [row.op_key, row.kind, row.status, row.order_id, row.attempt_id]),
      [['undo-void:att-1:0', 'void', 'succeeded', null, 'att-1']],
    );
  });

  test('a provider that answers not_supported is captured and then refunded under keyed steps', async () => {
    const s = authorized();
    s.provider.voidSupported = false;
    assert.deepEqual(await undoPayment(s.sdk, input), { outcome: 'refunded', step: null });
    assert.equal(inputOf(s, 'capture').amount, '1000');
    assert.equal(inputOf(s, 'refund').refund_key, 'undo-refund:att-1:0');
    assert.equal(inputOf(s, 'refund').amount, '1000');
    const rows = await undoRows(s);
    assert.deepEqual(rows.map((row) => `${row.op_key}=${row.status}`).sort(), [
      'undo-capture:att-1:0=succeeded',
      'undo-refund:att-1:0=succeeded',
      'undo-void:att-1:0=not_supported',
    ]);
  });

  test('a payment the caller knows is captured skips the void and refunds what the provider captured', async () => {
    const s = stubCtx();
    s.provider.status = 'captured';
    s.provider.amount = '1500';
    s.provider.captured = '1500';
    const result = await undoPayment(s.sdk, { ...input, status: 'captured' });
    assert.equal(result.outcome, 'refunded');
    assert.equal(s.slotCalls('voidPayment').length, 0);
    assert.equal(s.slotCalls('capture').length, 0);
    assert.equal(inputOf(s, 'refund').amount, '1500');
  });

  test('a failed step is a failed row, announces payment.undo_failed, and a later run finishes the rest', async () => {
    const s = authorized();
    s.provider.voidSupported = false;
    s.provider.failNext.set('capture', 'unavailable');
    assert.deepEqual(await undoPayment(s.sdk, input), { outcome: 'failed', step: 'capture' });
    assert.equal(s.slotCalls('refund').length, 0);
    assert.deepEqual(
      s.emitted.map((event) => [event.name, event.payload]),
      [
        [
          'payment.undo_failed',
          { attempt_id: 'att-1', tender: 0, provider: 'p', step: 'capture', code: 'unavailable' },
        ],
      ],
    );
    const failed = (await undoRows(s)).find((row) => row.op_key === 'undo-capture:att-1:0');
    assert.equal(failed?.status, 'failed');
    assert.equal(failed?.error_code, 'unavailable');

    assert.deepEqual(await undoPayment(s.sdk, input), { outcome: 'refunded', step: null });
    assert.equal(s.slotCalls('voidPayment').length, 1, 'the unsupported void is not asked again');
    assert.equal(s.slotCalls('capture').length, 2);
    assert.equal(s.slotCalls('refund').length, 1);
  });

  test('repeating a finished undo with the same key makes no second provider effect', async () => {
    const s = authorized();
    s.provider.voidSupported = false;
    await undoPayment(s.sdk, input);
    const before = providerEffects(s).length;
    assert.equal((await undoPayment(s.sdk, input)).outcome, 'refunded');
    assert.equal(providerEffects(s).length, before);
    assert.equal(s.provider.refunds.size, 1);

    const voided = authorized();
    await undoPayment(voided.sdk, input);
    assert.deepEqual(await undoPayment(voided.sdk, input), { outcome: 'voided', step: null });
    assert.equal(voided.slotCalls('voidPayment').length, 1);
  });

  test('a void that fails for another reason stops the undo and is announced', async () => {
    const s = authorized();
    s.provider.failNext.set('voidPayment', 'unavailable');
    assert.deepEqual(await undoPayment(s.sdk, input), { outcome: 'failed', step: 'void' });
    assert.equal(s.slotCalls('capture').length, 0);
    assert.deepEqual(
      s.emitted.map((event) => event.name),
      ['payment.undo_failed'],
    );
  });

  for (const voidSupported of [true, false]) {
    test(`two callers undoing the same payment at once both finish (void supported: ${voidSupported})`, async () => {
      const s = authorized();
      s.provider.voidSupported = voidSupported;
      // Both callers reach each provider call before either one writes its step's result.
      const slots = s.sdk.slots as { call: (input: { handler: string }) => Promise<unknown> };
      const call = slots.call;
      const arrived = new Map<string, number>();
      const waiting = new Map<string, () => void>();
      slots.call = async (request) => {
        const seen = (arrived.get(request.handler) ?? 0) + 1;
        arrived.set(request.handler, seen);
        if (seen === 1) await new Promise<void>((resolve) => waiting.set(request.handler, resolve));
        else waiting.get(request.handler)?.();
        return call(request);
      };
      const outcome = voidSupported ? 'voided' : 'refunded';
      assert.deepEqual(await Promise.all([undoPayment(s.sdk, input), undoPayment(s.sdk, input)]), [
        { outcome, step: null },
        { outcome, step: null },
      ]);
      const settled = (await undoRows(s)).map((row) => `${row.op_key}=${row.status}`).sort();
      assert.deepEqual(
        settled,
        voidSupported
          ? ['undo-void:att-1:0=succeeded']
          : ['undo-capture:att-1:0=succeeded', 'undo-refund:att-1:0=succeeded', 'undo-void:att-1:0=not_supported'],
      );
      assert.equal(s.provider.refunds.size, voidSupported ? 0 : 1, 'one refund under its key');
    });
  }

  test('a status read that fails after an unsupported void is announced and nothing is captured', async () => {
    const s = authorized();
    s.provider.voidSupported = false;
    s.provider.failNext.set('getStatus', 'unavailable');
    assert.deepEqual(await undoPayment(s.sdk, input), { outcome: 'failed', step: 'status' });
    assert.equal(s.slotCalls('capture').length, 0);
    assert.equal(s.emitted.length, 1);
  });
});
