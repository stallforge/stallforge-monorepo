import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  checkOperation,
  derivePaymentState,
  holdsInvariant,
  type LedgerRow,
  type Operation,
  planCapture,
  planRefund,
  summarize,
  totalsOf,
} from '../src/ledger.ts';

const row = (kind: string, tender: number, amount: string, status = 'succeeded', provider = `p${tender}`) => ({
  kind,
  tender,
  amount,
  status,
  provider,
});
const badInput = { code: 'bad_input' };

describe('summarize', () => {
  const cases: [string, LedgerRow[], ReturnType<typeof summarize>['total']][] = [
    ['empty', [], { authorized: '0', captured: '0', refunded: '0', voided: '0' }],
    [
      'only succeeded rows count',
      [
        row('authorization', 0, '1000'),
        row('capture', 0, '400', 'failed'),
        row('capture', 0, '300', 'pending'),
        row('capture', 0, '200'),
      ],
      { authorized: '1000', captured: '200', refunded: '0', voided: '0' },
    ],
    [
      'two tenders add up in the total',
      [
        row('authorization', 0, '1000'),
        row('authorization', 1, '500'),
        row('capture', 0, '1000'),
        row('capture', 1, '500'),
        row('refund', 1, '200'),
      ],
      { authorized: '1500', captured: '1500', refunded: '200', voided: '0' },
    ],
    [
      'a voided tender',
      [row('authorization', 0, '700'), row('void', 0, '700')],
      { authorized: '700', captured: '0', refunded: '0', voided: '700' },
    ],
  ];
  for (const [name, rows, total] of cases) {
    test(name, () => assert.deepEqual(summarize(rows).total, total));
  }

  test('per tender sums carry the tender index and provider as digit strings', () => {
    const summary = summarize([
      row('authorization', 1, '500'),
      row('authorization', 0, '1000'),
      row('capture', 1, '500'),
      row('refund', 1, '100'),
    ]);
    assert.deepEqual(summary.tenders, [
      { tender: 0, provider: 'p0', authorized: '1000', captured: '0', refunded: '0', voided: '0' },
      { tender: 1, provider: 'p1', authorized: '500', captured: '500', refunded: '100', voided: '0' },
    ]);
  });

  test('rows written before tenders existed count as the first tender', () => {
    const summary = summarize([{ kind: 'authorization', amount: '900', status: 'succeeded', provider: 'p' }]);
    assert.equal(summary.tenders[0]?.tender, 0);
    assert.equal(summary.total.authorized, '900');
  });

  test('amounts beyond the safe integer range stay exact', () => {
    const summary = summarize([row('authorization', 0, '9007199254740993'), row('capture', 0, '9007199254740993')]);
    assert.equal(summary.total.captured, '9007199254740993');
  });
});

describe('payment state follows the ledger totals', () => {
  const states: [string, LedgerRow[], string][] = [
    ['authorized', [row('authorization', 0, '1000'), row('authorization', 1, '500')], 'authorized'],
    [
      'partially captured',
      [row('authorization', 0, '1000'), row('authorization', 1, '500'), row('capture', 0, '1000')],
      'partially_captured',
    ],
    [
      'captured',
      [
        row('authorization', 0, '1000'),
        row('authorization', 1, '500'),
        row('capture', 0, '1000'),
        row('capture', 1, '500'),
      ],
      'captured',
    ],
    [
      'partially refunded',
      [row('authorization', 0, '1000'), row('capture', 0, '1000'), row('refund', 0, '1')],
      'partially_refunded',
    ],
    ['refunded', [row('authorization', 0, '1000'), row('capture', 0, '1000'), row('refund', 0, '1000')], 'refunded'],
  ];
  for (const [name, rows, state] of states) {
    test(name, () => assert.equal(derivePaymentState(totalsOf(rows)), state));
  }
});

describe('operations that would break the invariant are refused', () => {
  const base = [row('authorization', 0, '1000'), row('authorization', 1, '500')];

  test('capture above the authorized amount of the tender', () => {
    assert.throws(() => checkOperation(base, { kind: 'capture', tender: 1, amount: 501n }), badInput);
    checkOperation(base, { kind: 'capture', tender: 1, amount: 500n });
  });

  test('refund above the captured amount of the tender', () => {
    const rows = [...base, row('capture', 0, '1000')];
    assert.throws(() => checkOperation(rows, { kind: 'refund', tender: 1, amount: 1n }), badInput);
    assert.throws(() => checkOperation(rows, { kind: 'refund', tender: 0, amount: 1001n }), badInput);
    checkOperation(rows, { kind: 'refund', tender: 0, amount: 1000n });
  });

  test('capture after a void, and a void after a capture', () => {
    assert.throws(
      () => checkOperation([...base, row('void', 1, '500')], { kind: 'capture', tender: 1, amount: 1n }),
      badInput,
    );
    assert.throws(
      () => checkOperation([...base, row('capture', 0, '10')], { kind: 'void', tender: 0, amount: 1000n }),
      badInput,
    );
  });

  test('a pending refund holds its share of the balance', () => {
    const rows = [...base, row('capture', 0, '1000'), row('refund', 0, '600', 'pending')];
    assert.throws(() => checkOperation(rows, { kind: 'refund', tender: 0, amount: 401n }), badInput);
    checkOperation(rows, { kind: 'refund', tender: 0, amount: 400n });
  });

  test('amounts must be above zero', () => {
    assert.throws(() => checkOperation(base, { kind: 'capture', tender: 0, amount: 0n }), badInput);
  });
});

// Small seeded generator so a failing sequence can be replayed from its seed.
function generator(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % max;
  };
}

describe('property: random operation sequences never break the invariant', () => {
  const kinds: Operation['kind'][] = ['authorization', 'capture', 'refund', 'void'];
  test('200 seeded sequences of 40 operations over three tenders', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = generator(seed);
      const rows: LedgerRow[] = [];
      let accepted = 0;
      for (let step = 0; step < 40; step += 1) {
        const op: Operation = {
          kind: kinds[next(kinds.length)] ?? 'capture',
          tender: next(3),
          amount: BigInt(next(1200)),
        };
        try {
          checkOperation(rows, op);
          // A failed provider call leaves a failed row that must never count.
          const status = next(10) === 0 ? 'failed' : 'succeeded';
          rows.push(row(op.kind, op.tender, String(op.amount), status));
          accepted += 1;
        } catch (error) {
          assert.equal((error as { code?: string }).code, 'bad_input', `seed ${seed} step ${step}`);
        }
        for (const tender of [0, 1, 2]) {
          assert.ok(holdsInvariant(totalsOf(rows, { tender })), `seed ${seed} step ${step} tender ${tender}`);
        }
      }
      assert.ok(accepted > 0, `seed ${seed} accepted nothing`);
    }
  });

  test('the invariant check itself catches a broken ledger', () => {
    assert.equal(holdsInvariant(totalsOf([row('authorization', 0, '10'), row('capture', 0, '11')])), false);
    assert.equal(
      holdsInvariant(totalsOf([row('authorization', 0, '10'), row('capture', 0, '10'), row('refund', 0, '11')])),
      false,
    );
    assert.equal(
      holdsInvariant(totalsOf([row('authorization', 0, '10'), row('void', 0, '10'), row('capture', 0, '1')])),
      false,
    );
  });
});

describe('capture and refund plans', () => {
  const two = [row('authorization', 0, '1000'), row('authorization', 1, '500')];

  test('capture with no amount takes every tender for its own remainder, first to last', () => {
    assert.deepEqual(planCapture(two), [
      { tender: 0, amount: 1000n },
      { tender: 1, amount: 500n },
    ]);
  });

  test('a capture amount fills tenders first to last', () => {
    assert.deepEqual(planCapture(two, '1200'), [
      { tender: 0, amount: 1000n },
      { tender: 1, amount: 200n },
    ]);
    assert.throws(() => planCapture(two, '1501'), badInput);
  });

  const captured = [...two, row('capture', 0, '1000'), row('capture', 1, '500')];

  test('a refund spreads from the last tender to the first', () => {
    assert.deepEqual(planRefund(captured, '700'), [
      { tender: 1, amount: 500n },
      { tender: 0, amount: 200n },
    ]);
    assert.deepEqual(planRefund(captured, '300'), [{ tender: 1, amount: 300n }]);
  });

  test('a refund above the total balance is bad_input', () => {
    assert.throws(() => planRefund(captured, '1501'), badInput);
    assert.throws(() => planRefund([...captured, row('refund', 1, '500')], '1001'), badInput);
  });

  test('a refund for one tender stays on that tender', () => {
    assert.deepEqual(planRefund(captured, '400', 0), [{ tender: 0, amount: 400n }]);
    assert.throws(() => planRefund(captured, '501', 1), badInput);
  });

  test('the refund amount is a digit string above zero', () => {
    for (const amount of ['0', '-1', '1.5', 5, undefined]) {
      assert.throws(() => planRefund(captured, amount), badInput);
    }
  });
});
