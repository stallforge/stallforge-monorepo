import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadPublicFields, parsePublicFields } from '../../src/http/public-fields.mjs';

const filterOf = (allow) => parsePublicFields(JSON.stringify({ allow }), 'test');

test('only named fields survive, at every depth', () => {
  const apply = filterOf(['id', 'price.amount', 'price.currency']);
  assert.deepEqual(apply({ id: 'p1', secret: 'x', price: { amount: 5, currency: 'INR', cost: 2 }, stray: [1] }), {
    id: 'p1',
    price: { amount: 5, currency: 'INR' },
  });
});

test('fields inside arrays are filtered element by element', () => {
  const apply = filterOf(['items[].id', 'items[].price.amount', 'total']);
  const body = {
    total: 9,
    internal: true,
    items: [
      { id: 'a', cost: 1, price: { amount: 3, tax: 1 } },
      { id: 'b', note: 'x', price: { amount: 6, tax: 2 } },
    ],
  };
  assert.deepEqual(apply(body), {
    total: 9,
    items: [
      { id: 'a', price: { amount: 3 } },
      { id: 'b', price: { amount: 6 } },
    ],
  });
});

test('a top-level array and nested arrays work', () => {
  assert.deepEqual(
    filterOf(['[].id', '[].tags[]'])([
      { id: 1, x: 2, tags: ['a', 'b'] },
      { id: 2, y: 3 },
    ]),
    [{ id: 1, tags: ['a', 'b'] }, { id: 2 }],
  );
  assert.deepEqual(filterOf(['a[].b[].c'])({ a: [{ b: [{ c: 1, d: 2 }, { d: 3 }] }] }), {
    a: [{ b: [{ c: 1 }, {}] }],
  });
});

test('naming an object or an array keeps its whole subtree', () => {
  const apply = filterOf(['meta', 'list']);
  assert.deepEqual(apply({ meta: { a: 1, b: { c: 2 } }, list: [{ x: 1 }], other: 1 }), {
    meta: { a: 1, b: { c: 2 } },
    list: [{ x: 1 }],
  });
});

test('a value of the wrong shape is dropped, not passed through', () => {
  const apply = filterOf(['items[].id', 'price.amount']);
  assert.deepEqual(apply({ items: { id: 'x' }, price: 'free' }), {});
  assert.deepEqual(apply({ items: ['a', null, { id: 1, z: 2 }] }), { items: [{ id: 1 }] });
});

test('the filter never returns the input object and does not touch it', () => {
  const apply = filterOf(['a']);
  const input = { a: { b: 1 }, c: 2 };
  const out = apply(input);
  assert.deepEqual(input, { a: { b: 1 }, c: 2 });
  assert.notEqual(out.a, input.a);
});

test('scalars and null pass through only when the root names nothing else', () => {
  const apply = filterOf(['id']);
  assert.equal(apply(null), null);
  assert.equal(apply('text'), undefined);
  assert.equal(apply(5), undefined);
});

test('prototype keys in the data are never copied', () => {
  const apply = filterOf(['a']);
  const hostile = JSON.parse('{"a":1,"__proto__":{"polluted":true},"constructor":{"x":1}}');
  const out = apply(hostile);
  assert.deepEqual(out, { a: 1 });
  assert.equal({}.polluted, undefined);
});

test('an allow-list that names no field is a load error', () => {
  for (const text of ['{"allow":[]}', '{}', '{"allow":"id"}', '[]', 'null', '{"allow":[""]}', 'not json']) {
    assert.throws(() => parsePublicFields(text, 'f.json'), /f\.json/, text);
  }
});

test('malformed or unsafe paths are load errors', () => {
  for (const bad of [
    'a..b',
    '.a',
    'a.',
    'a b',
    '1a',
    'a[',
    'a[]b',
    '__proto__',
    'a.constructor',
    'a.prototype',
    'a[][]',
    '[]',
  ]) {
    assert.throws(() => filterOf([bad]), Error, bad);
  }
  assert.throws(() => filterOf(['a[]', 'a.b']), /conflict/);
  assert.throws(() => filterOf(['a', 'a']), /twice/);
  assert.throws(() => filterOf(Array.from({ length: 501 }, (_, i) => `f${i}`)), /500/);
});

test('loadPublicFields reads the file once, at load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-fields-'));
  try {
    const file = path.join(dir, 'public-fields.json');
    fs.writeFileSync(file, '{"allow":["id"]}');
    const apply = loadPublicFields(file);
    fs.writeFileSync(file, '{"allow":["id","secret"]}');
    assert.deepEqual(apply({ id: 1, secret: 2 }), { id: 1 });
    assert.throws(() => loadPublicFields(path.join(dir, 'missing.json')), /missing\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
