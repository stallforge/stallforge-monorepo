import assert from 'node:assert/strict';
import test from 'node:test';
import { brand } from '#contracts/src/brand/index.mjs';
import {
  allocate as refAllocate,
  calculate as refCalculate,
  exponentFor as refExponentFor,
  parseMinor as refParseMinor,
  roundDiv as refRoundDiv,
} from '#contracts/src/money/reference.mjs';
import vectors from '#contracts/vectors/money-vectors.json' with { type: 'json' };

test('the money subpath matches the contracts reference for three golden vectors', async () => {
  // Resolve through the brand module so source files never carry the product-name literal.
  const money = await import(`${brand.packageScope}/plugin-sdk/money`);
  const { allocate, calculate, exponentFor, parseMinor, roundDiv } = money;

  for (const vector of vectors.slice(0, 3)) {
    assert.deepEqual(
      calculate({
        currency: vector.currency,
        exponent: vector.exponent,
        rounding_mode: vector.rounding_mode,
        inclusive_policy: vector.inclusive_policy,
        lines: vector.lines,
        order_discount_fixed_minor: vector.order_discount_fixed_minor,
      }),
      refCalculate({
        currency: vector.currency,
        exponent: vector.exponent,
        rounding_mode: vector.rounding_mode,
        inclusive_policy: vector.inclusive_policy,
        lines: vector.lines,
        order_discount_fixed_minor: vector.order_discount_fixed_minor,
      }),
      vector.id,
    );
  }

  assert.deepEqual(allocate(100n, [1000n, 1000n, 1000n]), refAllocate(100n, [1000n, 1000n, 1000n]));
  assert.equal(roundDiv(5n, 10n, 'half_up'), refRoundDiv(5n, 10n, 'half_up'));
  assert.equal(parseMinor('1999'), refParseMinor('1999'));
  assert.equal(exponentFor('USD'), refExponentFor('USD'));
});
