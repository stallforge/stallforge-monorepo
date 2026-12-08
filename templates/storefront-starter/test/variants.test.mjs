import assert from 'node:assert/strict';
import test from 'node:test';
import { optionStates, pickVariant } from '../src/lib/variants.ts';

const product = {
  options: [
    { name: 'Color', values: ['Clay', 'Sand'] },
    { name: 'Size', values: ['300 ml', '450 ml'] },
  ],
  variants: [
    { id: 'v1', options: { Color: 'Clay', Size: '300 ml' } },
    { id: 'v2', options: { Color: 'Clay', Size: '450 ml' } },
    { id: 'v3', options: { Color: 'Sand', Size: '300 ml' } },
  ],
};

test('pickVariant needs every option and an exact match', () => {
  assert.equal(pickVariant(product, { Color: 'Clay', Size: '450 ml' }).id, 'v2');
  assert.equal(pickVariant(product, { Color: 'Sand', Size: '450 ml' }), null);
  assert.equal(pickVariant(product, { Color: 'Clay' }), null);
});

test('optionStates reports a value as unavailable when no variant has it under the other choices', () => {
  const states = optionStates(product, { Size: '450 ml' });
  assert.equal(states.Color.Clay.available, true);
  assert.equal(states.Color.Sand.available, false);
});

test('a product with no options and one variant picks that variant', () => {
  assert.equal(pickVariant({ options: [], variants: [{ id: 'only', options: null }] }, {}).id, 'only');
});
