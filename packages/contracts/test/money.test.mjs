import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';
import {
  allocate,
  assertWireAmount,
  calculate,
  calculateBig,
  EXPONENTS,
  evaluateCart,
  exponentFor,
  MAX_MINOR_UNITS,
  refundBig,
  roundDiv,
} from '../src/money/reference.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vectorsFile = path.join(root, 'vectors/money-vectors.json');
const pythonFile = path.join(root, 'vectors/reference_decimal.py');
const vectors = JSON.parse(fs.readFileSync(vectorsFile, 'utf8'));
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const python = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const pythonSkip = !python.error && python.status === 0 ? false : 'not run: python3 is not available';

function allStrings(value) {
  if (typeof value === 'string') return true;
  if (Array.isArray(value)) return value.every(allStrings);
  if (value !== null && typeof value === 'object') return Object.values(value).every(allStrings);
  return false;
}

const REQUIRED_CATEGORIES = [
  'zero_decimal',
  'three_decimal',
  'tax_inclusive',
  'tax_exclusive',
  'per_line_rounding',
  'discount_reduces_taxable',
  'fixed_discount_leftover',
  'percentage_discount',
  'partial_refund',
  'multi_event_refund',
  'half_even',
  'keep_net',
  'keep_gross',
  'taxed_shipping',
  'free_shipping',
  'zero_rate',
  'multiple_rates',
  'above_2_53',
];

test('the copied files match the recorded SHA-256 values', () => {
  const lines = fs.readFileSync(path.join(root, 'vectors/SHA256SUMS'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const [hash, name] = line.split(/\s+/);
    assert.equal(sha(path.join(root, 'vectors', name)), hash, name);
  }
});

test('the vector file has 61 vectors with complete fields and string amounts', () => {
  assert.equal(vectors.length, 61);
  assert.equal(new Set(vectors.map((v) => v.id)).size, vectors.length);
  for (const v of vectors) {
    for (const key of [
      'id',
      'categories',
      'description',
      'currency',
      'exponent',
      'rounding_mode',
      'inclusive_policy',
      'lines',
      'order_discount_fixed_minor',
      'refund_events',
      'expected',
      'worked',
    ]) {
      assert.ok(key in v, `${v.id} lacks ${key}`);
    }
    assert.ok(v.worked.length >= 2, `${v.id} has no worked steps`);
    assert.ok(
      allStrings(v.expected.lines) && allStrings(v.expected.order) && allStrings(v.expected.refunds),
      `${v.id} has a non-string expected value`,
    );
    for (const line of v.lines) assert.equal(typeof line.unit_price_minor, 'string');
  }
});

test('every required category has at least three vectors', () => {
  const counts = {};
  for (const v of vectors) for (const c of v.categories) counts[c] = (counts[c] ?? 0) + 1;
  for (const category of REQUIRED_CATEGORIES)
    assert.ok((counts[category] ?? 0) >= 3, `${category} has ${counts[category] ?? 0}`);
});

for (const v of vectors) {
  test(`vector ${v.id} reproduces its hand-worked expected values`, () => {
    assert.deepEqual(evaluateCart(v), v.expected);
  });
}

test('negative control: a changed expected value is detected', () => {
  const copy = structuredClone(vectors[0]);
  copy.expected.order.grand_total = String(BigInt(copy.expected.order.grand_total) + 1n);
  assert.notDeepEqual(evaluateCart(copy), copy.expected);
});

test('roundDiv rounds exact halves by mode', () => {
  assert.equal(roundDiv(5n, 10n, 'half_up'), 1n);
  assert.equal(roundDiv(5n, 10n, 'half_even'), 0n);
  assert.equal(roundDiv(15n, 10n, 'half_even'), 2n);
  assert.equal(roundDiv(25n, 10n, 'half_even'), 2n);
  assert.equal(roundDiv(14n, 10n), 1n);
  assert.equal(roundDiv(1n, 3n), 0n);
  assert.equal(roundDiv(2n, 3n), 1n);
  assert.throws(() => roundDiv(1n, 2n, 'half_down'));
  assert.throws(() => roundDiv(-1n, 2n), RangeError);
  assert.throws(() => roundDiv(1n, 0n), RangeError);
});

test('allocate gives leftover units to the largest remainders, ties to the lower index, and caps at the sum', () => {
  assert.deepEqual(allocate(100n, [1000n, 1000n, 1000n]), [34n, 33n, 33n]);
  assert.deepEqual(allocate(1000n, [3000n, 1000n, 333n]), [692n, 231n, 77n]);
  assert.deepEqual(allocate(5000n, [2000n, 1500n]), [2000n, 1500n]);
  assert.deepEqual(allocate(10n, [0n, 0n]), [0n, 0n]);
});

test('an amount given as a JavaScript number is refused and an amount above 2^53 is kept exactly', () => {
  const cart = {
    currency: 'USD',
    exponent: 2,
    lines: [{ id: 'L1', kind: 'item', unit_price_minor: 100, qty: 1, rate_bp: 0 }],
  };
  assert.throws(() => calculate(cart), TypeError);
  cart.lines[0].unit_price_minor = '9007199254740993';
  assert.equal(calculate(cart).order.grand_total, '9007199254740993');
});

test('the exponent table: vector currencies, bounds, and an unknown currency is refused', () => {
  for (const code of ['JPY', 'KRW', 'USD', 'EUR', 'GBP', 'CHF', 'KWD', 'BHD', 'OMR'])
    assert.ok(code in EXPONENTS, code);
  assert.equal(exponentFor('JPY'), 0);
  assert.equal(exponentFor('USD'), 2);
  assert.equal(exponentFor('KWD'), 3);
  for (const [code, exponent] of Object.entries(EXPONENTS)) {
    assert.match(code, /^[A-Z]{3}$/);
    assert.ok([0, 2, 3].includes(exponent), code);
  }
  assert.throws(() => exponentFor('ZZZ'), /unknown_currency/);
  assert.throws(() => calculate({ currency: 'ZZZ', lines: [] }), /unknown_currency/);
  assert.throws(() => calculate({ currency: 'USD', exponent: 3, lines: [] }), /exponent/);
});

test('assertWireAmount accepts canonical digit strings up to the bigint limit and nothing else', () => {
  assert.equal(assertWireAmount('0'), 0n);
  assert.equal(assertWireAmount('9223372036854775807'), MAX_MINOR_UNITS);
  assert.throws(() => assertWireAmount('9223372036854775808'), /amount_out_of_range/);
  for (const bad of ['007', '-1', '', '1.5', ' 1', 12, null, undefined, 1n])
    assert.throws(() => assertWireAmount(bad), TypeError);
});

const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
ajv.addSchema(JSON.parse(fs.readFileSync(path.join(root, 'schemas/money.schema.json'), 'utf8')));
const validCart = ajv.getSchema('urn:money:0#/$defs/cart_input');
const validMoney = ajv.getSchema('urn:money:0#/$defs/money');

test('every vector input validates against the cart schema', () => {
  for (const v of vectors) {
    const input = {};
    for (const key of [
      'currency',
      'exponent',
      'rounding_mode',
      'inclusive_policy',
      'lines',
      'order_discount_fixed_minor',
      'refund_events',
    ])
      input[key] = v[key];
    assert.equal(validCart(input), true, `${v.id}: ${JSON.stringify(validCart.errors)}`);
  }
});

test('the wire schema refuses numbers, leading zeros, 20 digits, amounts above the bigint limit, lowercase currency and unknown fields', () => {
  assert.equal(validMoney({ amount: '9223372036854775807', currency: 'USD' }), true);
  assert.equal(validMoney({ amount: '1999', currency: 'USD' }), true);
  for (const bad of [
    { amount: 1999, currency: 'USD' },
    { amount: '01', currency: 'USD' },
    { amount: '12345678901234567890', currency: 'USD' },
    { amount: '9223372036854775808', currency: 'USD' },
    { amount: '9999999999999999999', currency: 'USD' },
    { amount: '1', currency: 'usd' },
    { amount: '1', currency: 'USD', extra: 1 },
  ])
    assert.equal(validMoney(bad), false, JSON.stringify(bad));
});

// A small seeded random-cart check of the invariants in the spec.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, items) => items[int(rng, 0, items.length - 1)];

function randomCart(rng) {
  const policy = pick(rng, [null, null, 'keep_gross', 'keep_net']);
  const count = int(rng, 1, 5);
  const lines = [];
  for (let i = 0; i < count; i += 1) {
    const shipping = i === count - 1 && count > 1 && rng() < 0.3;
    const line = {
      id: `L${i + 1}`,
      kind: shipping ? 'shipping' : 'item',
      unit_price_minor: String(int(rng, 1, 2_000_000)),
      qty: shipping ? 1 : int(rng, 1, 5),
      rate_bp: pick(rng, [0, 500, 825, 1900, 2100]),
      origin_rate_bp: policy === 'keep_net' ? pick(rng, [0, 700, 2000]) : null,
      discount_pct_bp: null,
      free_shipping: false,
    };
    const roll = rng();
    if (shipping && roll < 0.5) line.free_shipping = true;
    else if (!shipping && roll < 0.3) line.discount_pct_bp = pick(rng, [500, 1000, 2500, 10000]);
    lines.push(line);
  }
  return {
    currency: pick(rng, ['USD', 'EUR', 'JPY', 'KWD']),
    rounding_mode: pick(rng, ['half_up', 'half_even']),
    inclusive_policy: policy,
    lines,
    order_discount_fixed_minor: rng() < 0.4 ? String(int(rng, 0, 500_000)) : null,
    refund_events: [],
  };
}

test('300 random carts keep every sum, discount and refund invariant', () => {
  const rng = mulberry32(7);
  for (let n = 0; n < 300; n += 1) {
    const cart = randomCart(rng);
    const result = calculateBig(cart);
    const sum = (key) => result.lines.reduce((acc, line) => acc + line[key], 0n);
    assert.equal(result.order.grand_total, sum('total'));
    assert.equal(result.order.tax_total, sum('tax'));
    for (const line of result.lines) {
      assert.ok(line.discount <= line.subtotal);
      assert.equal(line.taxable, line.subtotal - line.discount);
    }
    const events = [];
    for (const line of cart.lines) {
      let left = line.qty;
      let k = 0;
      while (left > 0) {
        const take = int(rng, 1, left);
        events[k] ??= {};
        events[k][line.id] = take;
        left -= take;
        k += 1;
      }
    }
    const paid = new Map();
    for (const event of refundBig(cart, events, result)) {
      for (const [id, amounts] of Object.entries(event.lines)) {
        const before = paid.get(id) ?? { total: 0n, tax: 0n };
        paid.set(id, { total: before.total + amounts.total, tax: before.tax + amounts.tax });
      }
    }
    for (const line of result.lines) {
      assert.equal(paid.get(line.id).total, line.total, `cart ${n} line ${line.id} total`);
      assert.equal(paid.get(line.id).tax, line.tax, `cart ${n} line ${line.id} tax`);
    }
  }
});

test('random allocations sum to the smaller of the total and the weights', () => {
  const rng = mulberry32(11);
  for (let n = 0; n < 300; n += 1) {
    const weights = Array.from({ length: int(rng, 1, 6) }, () => BigInt(int(rng, 0, 100000)));
    const total = BigInt(int(rng, 0, 400000));
    const shares = allocate(total, weights);
    const weightSum = weights.reduce((a, b) => a + b, 0n);
    const expected = weightSum === 0n ? 0n : total < weightSum ? total : weightSum;
    assert.equal(
      shares.reduce((a, b) => a + b, 0n),
      expected,
    );
    for (const [i, share] of shares.entries()) assert.ok(share <= weights[i]);
  }
});

test('a line with quantity 0 refunds 0 with quantity 0 and refuses a larger quantity', () => {
  const cart = {
    currency: 'USD',
    lines: [
      { id: 'L0', kind: 'item', unit_price_minor: '1000', qty: 0, rate_bp: 0 },
      { id: 'L1', kind: 'item', unit_price_minor: '1000', qty: 1, rate_bp: 0 },
    ],
  };
  const events = refundBig(cart, [{ L0: 0, L1: 1 }]);
  assert.equal(events[0].lines.L0.total, 0n);
  assert.equal(events[0].lines.L0.tax, 0n);
  assert.equal(events[0].total, 1000n);
  assert.throws(() => refundBig(cart, [{ L0: 1 }]), RangeError);
});

test('a refund beyond the quantity or on an unknown line is refused', () => {
  const cart = { currency: 'USD', lines: [{ id: 'L1', kind: 'item', unit_price_minor: '1000', qty: 2, rate_bp: 0 }] };
  assert.throws(() => refundBig(cart, [{ L1: 3 }]), RangeError);
  assert.throws(() => refundBig(cart, [{ L9: 1 }]), /unknown line/);
});

test('the Python reference accepts the vectors and rejects a changed one', { skip: pythonSkip }, () => {
  const good = spawnSync('python3', [pythonFile, '--check', vectorsFile], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stdout + good.stderr);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'money-test-'));
  try {
    const changed = structuredClone(vectors);
    changed[0].expected.order.tax_total = '999999';
    const file = path.join(scratch, 'changed.json');
    fs.writeFileSync(file, JSON.stringify(changed));
    const bad = spawnSync('python3', [pythonFile, '--check', file], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /MISMATCH v01/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('the spec is accepted after the human spot-check and keeps its section outline', () => {
  const spec = fs.readFileSync(path.join(root, 'specs/money.md'), 'utf8');
  assert.match(spec, /\*\*Status: accepted\.\*\*/);
  assert.doesNotMatch(spec, /\*\*Status: provisional\.\*\*/);
  assert.match(spec, /money_spot_check/);
  for (const heading of [
    '## 1. Wire format',
    '## 2. Rounding',
    '## 3. Line amounts',
    '## 4. Tax',
    '## 5. Refunds',
    '## 6. Invariants every implementation must keep',
  ]) {
    assert.ok(spec.includes(heading), heading);
  }
});
