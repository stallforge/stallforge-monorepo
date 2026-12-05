import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import { calculateTax, pickRule, type TaxRule } from '../src/match.ts';

const NOW = Date.parse('2026-06-15T12:00:00.000Z');

let counter = 0;
function rule(extra: Partial<TaxRule> = {}): TaxRule {
  counter += 1;
  return {
    id: `r${String(counter).padStart(4, '0')}`,
    country: 'IN',
    region: '',
    tax_class: 'standard',
    rate_bps: 1800,
    name: 'GST 18',
    jurisdiction: 'IN',
    starts_at: null,
    ends_at: null,
    priority: 0,
    active: true,
    ...extra,
  };
}

const dest = (country = 'IN', region: string | null = null) => ({ country, region });

describe('pickRule', () => {
  test('country, region and class decide the candidates', () => {
    const country = rule({ rate_bps: 1800 });
    const regional = rule({ region: 'IN-KA', rate_bps: 1900 });
    const reduced = rule({ tax_class: 'reduced', rate_bps: 500 });
    const rules = [country, regional, reduced];
    assert.equal(pickRule(rules, dest('IN'), 'standard', NOW)?.id, country.id);
    assert.equal(pickRule(rules, dest('IN', 'IN-MH'), 'standard', NOW)?.id, country.id);
    assert.equal(pickRule(rules, dest('IN', 'IN-KA'), 'standard', NOW)?.id, regional.id);
    assert.equal(pickRule(rules, dest('IN', 'IN-KA'), 'reduced', NOW)?.id, reduced.id);
    assert.equal(pickRule(rules, dest('US'), 'standard', NOW), null);
    assert.equal(pickRule(rules, dest('IN'), 'zero', NOW), null);
  });

  test('a rule with a region never matches a destination without one', () => {
    assert.equal(pickRule([rule({ region: 'IN-KA' })], dest('IN', null), 'standard', NOW), null);
  });

  test('priority beats region; region beats id on a tie; the lowest id breaks the last tie', () => {
    const regional = rule({ region: 'IN-KA', priority: 0, rate_bps: 1900 });
    const strong = rule({ priority: 3, rate_bps: 2100 });
    assert.equal(pickRule([regional, strong], dest('IN', 'IN-KA'), 'standard', NOW)?.id, strong.id);
    const plain = rule({ priority: 3, rate_bps: 2000 });
    const withRegion = rule({ priority: 3, region: 'IN-KA', rate_bps: 2200 });
    assert.equal(pickRule([plain, withRegion], dest('IN', 'IN-KA'), 'standard', NOW)?.id, withRegion.id);
    const first = rule({ rate_bps: 1 });
    const second = rule({ rate_bps: 2 });
    assert.equal(pickRule([second, first], dest(), 'standard', NOW)?.id, first.id);
    assert.equal(pickRule([first, second], dest(), 'standard', NOW)?.id, first.id);
  });

  test('the window is start inclusive and end exclusive, and null bounds are open', () => {
    const windowed = rule({
      starts_at: '2026-06-15T12:00:00.000Z',
      ends_at: '2026-06-16T12:00:00.000Z',
    });
    assert.equal(pickRule([windowed], dest(), 'standard', NOW - 1), null);
    assert.equal(pickRule([windowed], dest(), 'standard', NOW)?.id, windowed.id);
    assert.equal(pickRule([windowed], dest(), 'standard', Date.parse('2026-06-16T11:59:59.999Z'))?.id, windowed.id);
    assert.equal(pickRule([windowed], dest(), 'standard', Date.parse('2026-06-16T12:00:00.000Z')), null);
    assert.ok(pickRule([rule({ starts_at: null, ends_at: null })], dest(), 'standard', NOW));
  });

  test('an inactive, ended or not yet started rule is ignored even with a high priority', () => {
    const live = rule({ priority: 0, rate_bps: 1800 });
    const rules = [
      live,
      rule({ priority: 99, active: false }),
      rule({ priority: 98, ends_at: '2026-01-01T00:00:00.000Z' }),
      rule({ priority: 97, starts_at: '2027-01-01T00:00:00.000Z' }),
    ];
    assert.equal(pickRule(rules, dest(), 'standard', NOW)?.id, live.id);
  });
});

describe('calculateTax', () => {
  const base = (extra: Partial<Parameters<typeof calculateTax>[0]> = {}) => ({
    destination: dest(),
    lines: [{ line_id: 'l1', amount: '1000', tax_class: null, quantity: 1 }],
    shipping: null,
    shippingTaxClass: 'standard',
    rules: [rule({ rate_bps: 1800 })],
    now: NOW,
    ...extra,
  });

  test('a line with no matching rule gets zero tax and the call does not fail', () => {
    const result = calculateTax(base({ destination: dest('ZZ') }));
    assert.deepEqual(result, {
      lines: [
        {
          line_id: 'l1',
          tax: '0',
          rate_bps: 0,
          name: 'No tax',
          jurisdiction: null,
          rounding: 'half_up',
        },
      ],
      shipping_tax: '0',
      total_tax: '0',
    });
  });

  test('a null line class means standard and the rule supplies name and jurisdiction', () => {
    const result = calculateTax(base());
    assert.deepEqual(result.lines, [
      {
        line_id: 'l1',
        tax: '180',
        rate_bps: 1800,
        name: 'GST 18',
        jurisdiction: 'IN',
        rounding: 'half_up',
      },
    ]);
    assert.equal(result.total_tax, '180');
  });

  test('half-way amounts round up and everything else rounds to nearest', () => {
    const cases: Array<[string, number, string]> = [
      ['1999', 825, '165'],
      ['1', 5000, '1'],
      ['1', 4999, '0'],
      ['3', 1666, '0'],
      ['3', 1667, '1'],
      ['1000', 0, '0'],
      ['0', 1800, '0'],
      ['999999999999999', 100000, '9999999999999990'],
    ];
    for (const [amount, rate, expected] of cases) {
      const result = calculateTax(
        base({
          lines: [{ line_id: 'l1', amount, tax_class: null, quantity: 1 }],
          rules: [rule({ rate_bps: rate })],
        }),
      );
      assert.equal(result.lines[0]?.tax, expected, `${amount} at ${rate}`);
    }
  });

  test('shipping uses the shipping class rule, and no shipping amount gives zero', () => {
    const rules = [rule({ rate_bps: 1800 }), rule({ tax_class: 'reduced', rate_bps: 500 })];
    const standard = calculateTax(base({ rules, shipping: '500' }));
    assert.equal(standard.shipping_tax, '90');
    assert.equal(standard.total_tax, '270');
    const reduced = calculateTax(base({ rules, shipping: '500', shippingTaxClass: 'reduced' }));
    assert.equal(reduced.shipping_tax, '25');
    assert.equal(reduced.total_tax, '205');
    assert.equal(calculateTax(base({ rules })).shipping_tax, '0');
  });

  test('results come back one per input line, in input order', () => {
    const rules = [rule({ rate_bps: 1800 }), rule({ tax_class: 'reduced', rate_bps: 500 })];
    const result = calculateTax(
      base({
        rules,
        lines: [
          { line_id: 'z', amount: '100', tax_class: 'reduced', quantity: 1 },
          { line_id: 'a', amount: '100', tax_class: null, quantity: 2 },
          { line_id: 'm', amount: '100', tax_class: 'unknown-class', quantity: 1 },
        ],
      }),
    );
    assert.deepEqual(
      result.lines.map((line) => [line.line_id, line.tax]),
      [
        ['z', '5'],
        ['a', '18'],
        ['m', '0'],
      ],
    );
  });
});

function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('sum rule', () => {
  test('total_tax equals the sum of the parts for random tables and amounts', () => {
    const next = generator(20260615);
    const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)] as T;
    const countries = ['IN', 'US', 'DE'];
    const regions = ['', '', 'IN-KA', 'IN-MH'];
    const classes = ['standard', 'reduced', 'zero'];
    for (let round = 0; round < 300; round += 1) {
      const rules: TaxRule[] = Array.from({ length: Math.floor(next() * 9) }, (_, index) => ({
        id: `p${String(index).padStart(3, '0')}`,
        country: pick(countries),
        region: pick(regions),
        tax_class: pick(classes),
        rate_bps: Math.floor(next() * 100001),
        name: `rule ${index}`,
        jurisdiction: next() < 0.5 ? null : 'J',
        starts_at: next() < 0.7 ? null : new Date(NOW + (next() - 0.5) * 86_400_000 * 10).toISOString(),
        ends_at: next() < 0.7 ? null : new Date(NOW + (next() - 0.5) * 86_400_000 * 10).toISOString(),
        priority: Math.floor(next() * 4),
        active: next() < 0.8,
      }));
      const destination = {
        country: pick(countries),
        region: next() < 0.5 ? null : pick(['IN-KA', 'IN-MH']),
      };
      const lines = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, index) => ({
        line_id: `l${index}`,
        amount: (BigInt(Math.floor(next() * 1e9)) * BigInt(1 + Math.floor(next() * 1e6))).toString(),
        tax_class: next() < 0.2 ? null : pick(classes),
        quantity: 1 + Math.floor(next() * 5),
      }));
      const shipping = next() < 0.5 ? null : String(Math.floor(next() * 1e7));
      const shippingTaxClass = pick(classes);
      const result = calculateTax({ destination, lines, shipping, shippingTaxClass, rules, now: NOW });

      assert.equal(result.lines.length, lines.length);
      let sum = BigInt(result.shipping_tax);
      for (const [index, entry] of result.lines.entries()) {
        const input = lines[index];
        assert.ok(input);
        assert.equal(entry.line_id, input.line_id);
        const tax = BigInt(entry.tax);
        assert.ok(tax >= 0n, `negative tax in round ${round}`);
        const wanted = input.tax_class ?? 'standard';
        const winner = rules
          .filter(
            (candidate) =>
              candidate.active &&
              candidate.country === destination.country &&
              (candidate.region === '' || candidate.region === destination.region) &&
              candidate.tax_class === wanted &&
              (candidate.starts_at === null || Date.parse(candidate.starts_at) <= NOW) &&
              (candidate.ends_at === null || NOW < Date.parse(candidate.ends_at)),
          )
          .sort(
            (a, b) =>
              b.priority - a.priority || Number(a.region === '') - Number(b.region === '') || (a.id < b.id ? -1 : 1),
          )[0];
        const expected =
          winner === undefined ? 0n : (BigInt(input.amount) * BigInt(winner.rate_bps) * 2n + 10000n) / 20000n;
        assert.equal(tax, expected, `round ${round} line ${index}`);
        sum += tax;
      }
      assert.equal(BigInt(result.total_tax), sum, `round ${round}`);
    }
  });
});

type VectorLine = {
  id: string;
  unit_price_minor: string;
  qty: number;
  rate_bp: number;
  discount_pct_bp: number | null;
  free_shipping: boolean;
};

type Vector = {
  id: string;
  inclusive_policy: string | null;
  rounding_mode: string;
  order_discount_fixed_minor: string | null;
  lines: VectorLine[];
  expected: { lines: Record<string, { tax: string }>; order: { tax_total: string } };
};

function isVector(value: unknown): value is Vector {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string' && Array.isArray(row.lines) && typeof row.expected === 'object';
}

function loadVectors(): Vector[] {
  const raw: unknown = JSON.parse(
    fs.readFileSync(new URL('../../../packages/contracts/vectors/money-vectors.json', import.meta.url), 'utf8'),
  );
  assert.ok(Array.isArray(raw), 'the vector file is a list');
  return raw.filter(isVector);
}

describe('golden vectors', () => {
  test('plain exclusive half-up vectors reproduce their tax', () => {
    const eligible = loadVectors().filter(
      (vector) =>
        vector.inclusive_policy === null &&
        vector.rounding_mode === 'half_up' &&
        vector.order_discount_fixed_minor === null &&
        vector.lines.every((line) => line.discount_pct_bp === null && !line.free_shipping),
    );
    assert.ok(eligible.length > 0, 'no eligible vectors found');
    for (const vector of eligible) {
      const rules = vector.lines.map((line, index) =>
        rule({ tax_class: `c${index}`, rate_bps: line.rate_bp, name: line.id }),
      );
      const result = calculateTax({
        destination: dest(),
        lines: vector.lines.map((line, index) => ({
          line_id: line.id,
          amount: (BigInt(line.unit_price_minor) * BigInt(line.qty)).toString(),
          tax_class: `c${index}`,
          quantity: line.qty,
        })),
        shipping: null,
        shippingTaxClass: 'standard',
        rules,
        now: NOW,
      });
      for (const line of result.lines) {
        assert.equal(line.tax, vector.expected.lines[line.line_id]?.tax, `${vector.id} ${line.line_id}`);
      }
      assert.equal(result.total_tax, vector.expected.order.tax_total, vector.id);
    }
  });
});
