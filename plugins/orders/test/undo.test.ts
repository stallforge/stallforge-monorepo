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
      // Hold the first caller inside each provider effect until the second caller observes the claimed pending row.
      const slots = s.sdk.slots as { call: (input: { handler: string }) => Promise<unknown> };
      const data = s.sdk.data as {
        insert_if_absent: (
          input: Record<string, unknown>,
        ) => Promise<{ inserted: boolean; row: Record<string, unknown> }>;
      };
      const call = slots.call;
      const insertIfAbsent = data.insert_if_absent;
      const effects = new Set(['voidPayment', 'capture', 'refund']);
      const secondObserved = new Set<string>();
      const inFlight = new Map<string, () => void>();
      data.insert_if_absent = async (request) => {
        const result = await insertIfAbsent(request);
        if (!result.inserted) {
          const kind = String(result.row.kind);
          const handler = kind === 'void' ? 'voidPayment' : kind;
          secondObserved.add(handler);
          inFlight.get(handler)?.();
          inFlight.delete(handler);
        }
        return result;
      };
      slots.call = async (request) => {
        if (
          effects.has(request.handler) &&
          !secondObserved.has(request.handler) &&
          s.slotCalls(request.handler).length === 0
        ) {
          await new Promise<void>((resolve) => inFlight.set(request.handler, resolve));
        }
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
      assert.equal(s.slotCalls('voidPayment').length, 1, 'voidPayment runs once');
      assert.equal(s.slotCalls('capture').length, voidSupported ? 0 : 1, 'capture runs at most once');
      assert.equal(s.slotCalls('refund').length, voidSupported ? 0 : 1, 'refund runs at most once');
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

  test('a non-recovery caller seeing a pending step reports in_progress without calling the provider', async () => {
    const s = authorized();
    await s.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'void',
      amount: '1000',
      status: 'pending',
      provider_ref: 'ps_1',
      op_key: 'undo-void:att-1:0',
      error_code: null,
    });
    assert.deepEqual(await undoPayment(s.sdk, { ...input, wait_ms: 0 }), { outcome: 'in_progress', step: 'void' });
    assert.equal(providerEffects(s).length, 0);
  });

  test('recovery settles a crashed pending void from provider status or calls voidPayment once', async () => {
    const applied = authorized();
    applied.provider.status = 'canceled';
    await applied.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'void',
      amount: '1000',
      status: 'pending',
      provider_ref: 'ps_1',
      op_key: 'undo-void:att-1:0',
      error_code: null,
    });
    assert.deepEqual(await undoPayment(applied.sdk, { ...input, recover: true }), { outcome: 'voided', step: null });
    assert.equal(applied.slotCalls('voidPayment').length, 0, 'provider already canceled');
    assert.equal((await undoRows(applied))[0]?.status, 'succeeded');

    const unapplied = authorized();
    await unapplied.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'void',
      amount: '1000',
      status: 'pending',
      provider_ref: 'ps_1',
      op_key: 'undo-void:att-1:0',
      error_code: null,
    });
    assert.deepEqual(
      await Promise.all([
        undoPayment(unapplied.sdk, { ...input, recover: true }),
        undoPayment(unapplied.sdk, { ...input, recover: true }),
      ]),
      [
        { outcome: 'voided', step: null },
        { outcome: 'voided', step: null },
      ],
    );
    assert.equal(unapplied.slotCalls('voidPayment').length, 1, 'overlapping recoveries call voidPayment once');
  });

  test('recovery settles crashed pending capture and refund steps from provider status without repeating effects', async () => {
    const midCapture = authorized();
    midCapture.provider.voidSupported = false;
    midCapture.provider.status = 'captured';
    midCapture.provider.captured = '1000';
    await midCapture.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'void',
      amount: '1000',
      status: 'not_supported',
      provider_ref: 'ps_1',
      op_key: 'undo-void:att-1:0',
      error_code: 'not_supported',
    });
    await midCapture.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'capture',
      amount: '1000',
      status: 'pending',
      provider_ref: 'ps_1',
      op_key: 'undo-capture:att-1:0',
      error_code: null,
    });
    assert.deepEqual(await undoPayment(midCapture.sdk, { ...input, recover: true }), {
      outcome: 'refunded',
      step: null,
    });
    assert.equal(midCapture.slotCalls('capture').length, 0, 'capture was already applied at the provider');
    assert.equal(midCapture.slotCalls('refund').length, 1);
    assert.equal(inputOf(midCapture, 'refund').refund_key, 'undo-refund:att-1:0');
    assert.deepEqual((await undoRows(midCapture)).map((row) => `${row.op_key}=${row.status}`).sort(), [
      'undo-capture:att-1:0=succeeded',
      'undo-refund:att-1:0=succeeded',
      'undo-void:att-1:0=not_supported',
    ]);

    const midRefund = authorized();
    midRefund.provider.voidSupported = false;
    midRefund.provider.status = 'refunded';
    midRefund.provider.captured = '1000';
    await midRefund.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'void',
      amount: '1000',
      status: 'not_supported',
      provider_ref: 'ps_1',
      op_key: 'undo-void:att-1:0',
      error_code: 'not_supported',
    });
    await midRefund.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'capture',
      amount: '1000',
      status: 'succeeded',
      provider_ref: 'ps_1',
      op_key: 'undo-capture:att-1:0',
      error_code: null,
    });
    await midRefund.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'refund',
      amount: '1000',
      status: 'pending',
      provider_ref: 'ps_1',
      op_key: 'undo-refund:att-1:0',
      error_code: null,
    });
    assert.deepEqual(await undoPayment(midRefund.sdk, { ...input, recover: true }), {
      outcome: 'refunded',
      step: null,
    });
    assert.equal(midRefund.slotCalls('capture').length, 0);
    assert.equal(midRefund.slotCalls('refund').length, 0, 'refund was already applied at the provider');
  });
});
