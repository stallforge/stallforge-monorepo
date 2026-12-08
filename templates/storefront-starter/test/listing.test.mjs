import assert from 'node:assert/strict';
import test from 'node:test';
import { parseListing, serializeListing } from '../src/lib/listing.ts';

const parse = (params) => parseListing(params, { currency: 'INR' });

test('only allowed keys reach the input and limit is fixed', () => {
  const { input } = parse({
    category: 'cat_1',
    min: '10.5',
    max: '99',
    available: 'true',
    sort: 'price_asc',
    limit: '500',
    option: 'x',
  });
  assert.deepEqual(input, {
    currency: 'INR',
    limit: 12,
    sort: 'price_asc',
    category: 'cat_1',
    available: 'true',
    price_min: '1050',
    price_max: '9900',
  });
});

test('bad values are dropped and named', () => {
  const { input, dropped } = parse({
    sort: 'cheapest',
    min: '1.999',
    cursor: 'a b',
    tag: 'x'.repeat(300),
    available: 'maybe',
  });
  assert.equal(input.sort, 'title');
  assert.deepEqual(dropped.sort(), ['available', 'cursor', 'min', 'sort', 'tag']);
});

test('a cursor is passed through only inside the alphabet and length', () => {
  assert.equal(parse({ cursor: 'abc_DEF-123=' }).input.cursor, 'abc_DEF-123=');
  assert.equal(parse({ cursor: 'a'.repeat(513) }).input.cursor, undefined);
});

test('min above max drops both', () => {
  const { input, dropped } = parse({ min: '50', max: '10' });
  assert.equal(input.price_min, undefined);
  assert.equal(input.price_max, undefined);
  assert.deepEqual(dropped, ['min', 'max']);
});

test('chips remove one filter and keep the rest', () => {
  const { chips } = parse({ category: 'cat_1', tag: 'clay', sort: 'title' });
  const category = chips.find((chip) => chip.label.startsWith('Category'));
  assert.equal(category.removeHref, '/shop?tag=clay');
});

test('serialize and parse round-trip every field', () => {
  const forms = [
    {},
    { category: 'c1' },
    { collection: 'c2', tag: 'clay', available: true },
    { min: '10', max: '20.5', sort: 'price_desc' },
    { category: 'c1', collection: 'c2', tag: 't', available: true, min: '1', max: '2' }, // default sort omitted from the URL
  ];
  for (const form of forms) {
    const query = Object.fromEntries(new URLSearchParams(serializeListing(form)));
    assert.deepEqual(parse(query).form, form);
  }
});
