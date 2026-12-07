import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { allocate, type DiscountRule, evaluateRules, parseRule, type RuleLine } from '../src/discounts.ts';

const NOW = new Date('2027-06-01T12:00:00.000Z');

function line(variant: string, product: string | null, gross: bigint): RuleLine {
  return { variant_id: variant, product_id: product, gross };
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

describe('allocate', () => {
  test('shares sum to min(total, sum of weights) and never exceed a weight', () => {
    const next = seeded(42);
    for (let run = 0; run < 200; run += 1) {
      const count = (next() % 6) + 1;
      const weights = Array.from({ length: count }, () => BigInt(next() % 5000));
      const total = BigInt(next() % 12000);
      const shares = allocate(total, weights);
      const sum = weights.reduce((a, b) => a + b, 0n);
      const expected = total <= 0n || sum <= 0n ? 0n : total > sum ? sum : total;
      assert.equal(
        shares.reduce((a, b) => a + b, 0n),
        expected,
        `run ${run}`,
      );
      for (const [index, share] of shares.entries()) {
        assert.ok(share >= 0n && share <= weights[index], `run ${run} index ${index}`);
      }
    }
  });

  test('a total above the weight sum is capped at the sum', () => {
    assert.deepEqual(allocate(1000n, [100n, 200n]), [100n, 200n]);
  });

  test('zero weights get nothing and an all-zero list gets nothing', () => {
    assert.deepEqual(allocate(10n, [0n, 5n, 0n]), [0n, 5n, 0n]);
    assert.deepEqual(allocate(10n, [0n, 0n]), [0n, 0n]);
    assert.deepEqual(allocate(0n, [3n, 4n]), [0n, 0n]);
  });

  test('leftover units go to the largest remainder, ties to the lowest index', () => {
    assert.deepEqual(allocate(1n, [1n, 1n, 1n]), [1n, 0n, 0n]);
    assert.deepEqual(allocate(2n, [1n, 1n, 1n]), [1n, 1n, 0n]);
    assert.deepEqual(allocate(10n, [1n, 2n]), [1n, 2n]);
    const shares = allocate(5n, [3n, 3n, 4n]);
    assert.equal(
      shares.reduce((a, b) => a + b, 0n),
      5n,
    );
    assert.deepEqual(shares, [2n, 1n, 2n]);
  });
});

describe('parseRule', () => {
  test('accepts the three rule shapes', () => {
    assert.deepEqual(parseRule({ type: 'percentage', bps: 1000 }), { type: 'percentage', bps: 1000 });
    assert.deepEqual(parseRule({ type: 'fixed', amount: '500', product_ids: ['p1'] }), {
      type: 'fixed',
      amount: '500',
      product_ids: ['p1'],
    });
    assert.deepEqual(parseRule({ type: 'free_shipping', min_subtotal: '100', valid_until: '2027-01-01T00:00:00Z' }), {
      type: 'free_shipping',
      min_subtotal: '100',
      valid_until: '2027-01-01T00:00:00Z',
    });
  });

  test('rejects bad shapes with bad_input', () => {
    const bad: unknown[] = [
      null,
      'percentage',
      { type: 'bogus' },
      { type: 'percentage', bps: 0 },
      { type: 'percentage', bps: 10001 },
      { type: 'percentage', bps: 10.5 },
      { type: 'percentage', bps: 100, extra: true },
      { type: 'fixed', amount: '0' },
      { type: 'fixed', amount: '-1' },
      { type: 'fixed', amount: '1.5' },
      { type: 'fixed', amount: '10', min_subtotal: '0' },
      { type: 'percentage', bps: 100, product_ids: [] },
      { type: 'percentage', bps: 100, product_ids: [''] },
      { type: 'percentage', bps: 100, product_ids: Array.from({ length: 101 }, (_, i) => `p${i}`) },
      { type: 'percentage', bps: 100, valid_until: 'not a date' },
      { type: 'free_shipping', product_ids: ['p1'] },
      { type: 'free_shipping', bps: 100 },
    ];
    for (const value of bad) {
      assert.throws(
        () => parseRule(value),
        (error: { code?: string }) => error.code === 'bad_input',
        JSON.stringify(value),
      );
    }
  });
});

describe('evaluateRules', () => {
  const rule = (value: DiscountRule) => [{ key: 'r1', rule: value }];

  test('a percentage rule on all lines takes 10 percent and splits it proportionally', () => {
    const outcome = evaluateRules({
      rules: rule({ type: 'percentage', bps: 1000 }),
      lines: [line('v1', 'p1', 6000n), line('v2', 'p2', 4000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('r1'), 1000n);
    assert.deepEqual(outcome.line_discounts, [600n, 400n]);
    assert.equal(outcome.shipping_discount, 0n);
  });

  test('product_ids limit the base and the shares to those products', () => {
    const outcome = evaluateRules({
      rules: rule({ type: 'percentage', bps: 1000, product_ids: ['p2'] }),
      lines: [line('v1', 'p1', 6000n), line('v2', 'p2', 4000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('r1'), 400n);
    assert.deepEqual(outcome.line_discounts, [0n, 400n]);
  });

  test('a fixed rule is capped at the eligible base', () => {
    const outcome = evaluateRules({
      rules: rule({ type: 'fixed', amount: '5000', product_ids: ['p1'] }),
      lines: [line('v1', 'p1', 3000n), line('v2', 'p2', 4000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('r1'), 3000n);
    assert.deepEqual(outcome.line_discounts, [3000n, 0n]);
  });

  test('a minimum subtotal above the cart gross gives nothing', () => {
    const outcome = evaluateRules({
      rules: rule({ type: 'percentage', bps: 1000, min_subtotal: '10001' }),
      lines: [line('v1', 'p1', 10000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('r1'), 0n);
    assert.deepEqual(outcome.line_discounts, [0n]);
  });

  test('a minimum subtotal equal to the cart gross applies', () => {
    const outcome = evaluateRules({
      rules: rule({ type: 'percentage', bps: 1000, min_subtotal: '10000' }),
      lines: [line('v1', 'p1', 10000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('r1'), 1000n);
  });

  test('the end instant is exclusive', () => {
    const at = evaluateRules({
      rules: rule({ type: 'percentage', bps: 1000, valid_until: NOW.toISOString() }),
      lines: [line('v1', 'p1', 10000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(at.amounts.get('r1'), 0n);
    const before = evaluateRules({
      rules: rule({ type: 'percentage', bps: 1000, valid_until: new Date(NOW.getTime() + 1000).toISOString() }),
      lines: [line('v1', 'p1', 10000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(before.amounts.get('r1'), 1000n);
  });

  test('free shipping takes the shipping amount and touches no line', () => {
    const outcome = evaluateRules({
      rules: rule({ type: 'free_shipping' }),
      lines: [line('v1', 'p1', 10000n)],
      shipping: 500n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('r1'), 500n);
    assert.equal(outcome.shipping_discount, 500n);
    assert.deepEqual(outcome.line_discounts, [0n]);
  });

  test('a later rule sees only what earlier rules left, so a line never goes below zero', () => {
    const outcome = evaluateRules({
      rules: [
        { key: 'a', rule: { type: 'fixed', amount: '900' } },
        { key: 'b', rule: { type: 'fixed', amount: '900' } },
      ],
      lines: [line('v1', 'p1', 1000n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('a'), 900n);
    assert.equal(outcome.amounts.get('b'), 100n);
    assert.deepEqual(outcome.line_discounts, [1000n]);
  });

  test('a full percentage discount zeroes every line', () => {
    const outcome = evaluateRules({
      rules: rule({ type: 'percentage', bps: 10000 }),
      lines: [line('v1', 'p1', 333n), line('v2', null, 667n)],
      shipping: 0n,
      now: NOW,
    });
    assert.equal(outcome.amounts.get('r1'), 1000n);
    assert.deepEqual(outcome.line_discounts, [333n, 667n]);
  });

  test('no rules leaves everything untouched', () => {
    const outcome = evaluateRules({ rules: [], lines: [line('v1', 'p1', 1000n)], shipping: 200n, now: NOW });
    assert.equal(outcome.amounts.size, 0);
    assert.deepEqual(outcome.line_discounts, [0n]);
    assert.equal(outcome.shipping_discount, 0n);
  });
});
