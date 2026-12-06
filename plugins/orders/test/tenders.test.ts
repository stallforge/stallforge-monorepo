import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { authorizeTenders, parseTenderRequests, splitTenders, type TenderState, tenderKey } from '../src/tenders.ts';
import { memorySdk } from './support/memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
const badInput = { code: 'bad_input' };

describe('tender requests', () => {
  test('the single payment form is one tender with no amount', () => {
    assert.deepEqual(parseTenderRequests({ payment: { provider: 'payment-manual', token: 't' } }), [
      { provider: 'payment-manual', token: 't', amount: null },
    ]);
  });

  test('payment and payments together are bad_input', () => {
    assert.throws(
      () =>
        parseTenderRequests({
          payment: { provider: 'a', token: 't' },
          payments: [{ provider: 'a', token: 't' }],
        }),
      badInput,
    );
  });

  test('neither form is bad_input', () => {
    assert.throws(() => parseTenderRequests({}), badInput);
  });

  test('payments needs 1 to 3 tenders', () => {
    assert.throws(() => parseTenderRequests({ payments: [] }), badInput);
    assert.throws(() => parseTenderRequests({ payments: 'x' }), badInput);
    const four = Array.from({ length: 4 }, () => ({ provider: 'a', token: 't', amount: '1' }));
    assert.throws(() => parseTenderRequests({ payments: four }), badInput);
  });

  test('at most one tender omits amount', () => {
    assert.throws(
      () =>
        parseTenderRequests({
          payments: [
            { provider: 'a', token: 't' },
            { provider: 'b', token: 't' },
          ],
        }),
      badInput,
    );
  });

  test('amount is a digit string above zero and unknown keys are refused', () => {
    for (const amount of ['0', '01', '-5', '1.5', 'abc', 5]) {
      assert.throws(() => parseTenderRequests({ payments: [{ provider: 'a', token: 't', amount }] }), badInput);
    }
    assert.throws(
      () => parseTenderRequests({ payments: [{ provider: 'a', token: 't', amount: '1', total: '1' }] }),
      badInput,
    );
    assert.throws(() => parseTenderRequests({ payment: { provider: 'a', token: 't', amount: '1' } }), badInput);
    assert.throws(() => parseTenderRequests({ payments: [{ provider: '', token: 't' }] }), badInput);
  });
});

describe('tender split', () => {
  const req = (provider: string, amount: string | null) => ({ provider, token: 't', amount });

  test('the single form takes the full server total', () => {
    assert.deepEqual(splitTenders([req('a', null)], '1500'), [{ tender: 0, provider: 'a', amount: '1500' }]);
  });

  test('amounts that add up exactly are kept in listed order', () => {
    assert.deepEqual(splitTenders([req('a', '1000'), req('b', '500')], '1500'), [
      { tender: 0, provider: 'a', amount: '1000' },
      { tender: 1, provider: 'b', amount: '500' },
    ]);
  });

  test('one tender without amount takes the remainder', () => {
    assert.deepEqual(splitTenders([req('a', null), req('b', '400')], '1500'), [
      { tender: 0, provider: 'a', amount: '1100' },
      { tender: 1, provider: 'b', amount: '400' },
    ]);
  });

  test('a sum that does not match the total is bad_input', () => {
    assert.throws(() => splitTenders([req('a', '1000'), req('b', '400')], '1500'), badInput);
  });

  test('a tender above the remaining total is bad_input', () => {
    assert.throws(() => splitTenders([req('a', '1000'), req('b', '600')], '1500'), badInput);
    assert.throws(() => splitTenders([req('a', '1600'), req('b', null)], '1500'), badInput);
  });

  test('a remainder tender with nothing left is bad_input', () => {
    assert.throws(() => splitTenders([req('a', '1500'), req('b', null)], '1500'), badInput);
  });

  test('totals beyond the safe integer range stay exact', () => {
    const plan = splitTenders([req('a', '9007199254740993'), req('b', null)], '9007199254740995');
    assert.equal(plan[1]?.amount, '2');
  });
});

type Call = { provider: string; handler: string; input: Record<string, unknown> };

function provider(name: string, log: Call[], options: { decline?: boolean; pending?: boolean; failVoid?: boolean }) {
  const sessions = new Map<string, string>();
  const note = (handler: string, input: Record<string, unknown>) => log.push({ provider: name, handler, input });
  return {
    createSession(input: Record<string, unknown>) {
      note('createSession', input);
      const id = `${name}_${String(input.order_id)}`;
      sessions.set(id, 'created');
      return { session_id: id, status: 'created' };
    },
    getStatus(input: Record<string, unknown>) {
      note('getStatus', input);
      return { status: sessions.get(String(input.session_id)) ?? 'created' };
    },
    authorize(input: Record<string, unknown>) {
      note('authorize', input);
      const status = options.decline ? 'declined' : options.pending ? 'pending' : 'authorized';
      sessions.set(String(input.session_id), status);
      return { status, code: options.decline ? 'card_declined' : null, redirect_url: null };
    },
    voidPayment(input: Record<string, unknown>) {
      note('voidPayment', input);
      if (options.failVoid) throw Object.assign(new Error('provider down'), { code: 'unavailable' });
      sessions.set(String(input.session_id), 'canceled');
      return { status: 'canceled' };
    },
  };
}

function setup(second: { decline?: boolean; pending?: boolean } = {}, first: { failVoid?: boolean } = {}) {
  const log: Call[] = [];
  const h = memorySdk({
    plugin: 'orders',
    manifests: [manifest],
    slots: { alpha: provider('alpha', log, first), beta: provider('beta', log, second) },
  });
  const saved: TenderState[][] = [];
  const tenders: TenderState[] = [
    { tender: 0, provider: 'alpha', amount: '1000', session_id: null, status: null },
    { tender: 1, provider: 'beta', amount: '500', session_id: null, status: null },
  ];
  const run = () =>
    authorizeTenders(h.sdk, {
      attemptId: 'att_9',
      tenders,
      tokens: ['tok_a', 'tok_b'],
      currency: 'USD',
      mode: 'test',
      captureMode: 'automatic',
      save: async (next) => {
        saved.push(structuredClone(next));
      },
    });
  return { h, log, saved, run };
}

const voids = async (h: ReturnType<typeof memorySdk>) =>
  (await h.sdk.data.list({ table: 'payments', where: { attempt_id: 'att_9' } })).items;

describe('authorize all or void all', () => {
  test('tenders are authorized in listed order, each with its own key and its own amount', async () => {
    const { log, run } = setup();
    const done = await run();
    assert.deepEqual(
      done.map((item) => item.status),
      ['authorized', 'authorized'],
    );
    const sessions = log.filter((call) => call.handler === 'createSession');
    assert.deepEqual(
      sessions.map((call) => [call.provider, call.input.order_id, call.input.amount]),
      [
        ['alpha', tenderKey('att_9', 0), '1000'],
        ['beta', tenderKey('att_9', 1), '500'],
      ],
    );
    // Several tenders authorize only; capture follows once every tender holds funds.
    assert.ok(sessions.every((call) => call.input.capture_method === 'manual'));
    assert.deepEqual(
      log.filter((call) => call.handler === 'authorize').map((call) => [call.provider, call.input.token]),
      [
        ['alpha', 'tok_a'],
        ['beta', 'tok_b'],
      ],
    );
  });

  test('when the second tender fails the first is voided and the failure names the tender', async () => {
    const { h, log, saved, run } = setup({ decline: true });
    await assert.rejects(run(), (error: { code?: string; details?: { tender?: number; status?: string } }) => {
      assert.equal(error.code, 'card_declined');
      assert.equal(error.details?.tender, 1);
      assert.equal(error.details?.status, 'declined');
      return true;
    });
    const voided = log.filter((call) => call.handler === 'voidPayment');
    assert.deepEqual(
      voided.map((call) => [call.provider, call.input.session_id]),
      [['alpha', `alpha_${tenderKey('att_9', 0)}`]],
    );
    assert.equal(log.filter((call) => call.handler === 'authorize').length, 2);
    const rows = await voids(h);
    assert.deepEqual(
      rows.map((row) => [row.kind, row.tender, row.status, row.order_id, row.op_key]),
      [['void', 0, 'succeeded', null, `void:${tenderKey('att_9', 0)}`]],
    );
    assert.deepEqual(
      saved.at(-1)?.map((item) => item.status),
      ['voided', 'declined'],
    );
    assert.equal(
      h.emitted.some((event) => event.name === 'payment.void_failed'),
      false,
    );
  });

  test('a pending tender beside an authorized one fails the split and both are voided', async () => {
    const { log, run } = setup({ pending: true });
    await assert.rejects(run(), { code: 'card_declined' });
    assert.deepEqual(
      log.filter((call) => call.handler === 'voidPayment').map((call) => call.provider),
      ['alpha', 'beta'],
    );
  });

  test('a failed void is a failed void row and announces payment.void_failed', async () => {
    const { h, run } = setup({ decline: true }, { failVoid: true });
    await assert.rejects(run(), { code: 'card_declined' });
    const rows = await voids(h);
    assert.deepEqual(
      rows.map((row) => [row.kind, row.tender, row.status]),
      [['void', 0, 'failed']],
    );
    const event = h.emitted.find((item) => item.name === 'payment.void_failed');
    assert.deepEqual(event?.payload, { attempt_id: 'att_9', tender: 0, provider: 'alpha', code: 'unavailable' });
  });

  test('tokens are never written to the ledger or the saved plan', async () => {
    const { h, saved, run } = setup({ decline: true });
    await assert.rejects(run());
    const stored = JSON.stringify({ saved, rows: await voids(h) });
    assert.equal(stored.includes('tok_a'), false);
    assert.equal(stored.includes('tok_b'), false);
  });

  test('a retry finishes from the saved plan without authorizing a held tender again', async () => {
    const first = setup();
    await first.run();
    const resumed = await authorizeTenders(first.h.sdk, {
      attemptId: 'att_9',
      tenders: first.saved.at(-1) ?? [],
      tokens: ['tok_a', 'tok_b'],
      currency: 'USD',
      mode: 'test',
      captureMode: 'automatic',
      save: async () => {},
    });
    assert.deepEqual(
      resumed.map((item) => item.status),
      ['authorized', 'authorized'],
    );
    assert.equal(first.log.filter((call) => call.handler === 'authorize').length, 2);
  });
});
