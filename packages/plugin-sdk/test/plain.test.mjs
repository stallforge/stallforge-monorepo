import assert from 'node:assert/strict';
import test from 'node:test';
import { assertPlain } from '../src/plain.mjs';

const circular = {};
circular.self = circular;
class Thing {}
let deep = {};
const top = deep;
for (let i = 0; i < 40; i += 1) {
  deep.next = {};
  deep = deep.next;
}

const accepted = {
  null: null,
  true: true,
  false: false,
  integer: 3,
  decimal: -1.5,
  string: 'text',
  array: [1, 'a', null, { a: [true] }],
  object: { a: { b: [1, 2, { c: 'd' }] } },
  nullPrototype: Object.assign(Object.create(null), { a: 1 }),
  shared: (() => {
    const inner = { v: 1 };
    return { a: inner, b: inner };
  })(),
};

const rejected = {
  function: () => 1,
  classInstance: new Thing(),
  date: new Date(),
  map: new Map(),
  set: new Set(),
  typedArray: new Uint8Array(2),
  buffer: Buffer.from('a'),
  bigint: 1n,
  symbol: Symbol('s'),
  undefinedValue: { a: undefined },
  topLevelUndefined: undefined,
  promise: Promise.resolve(1),
  error: new Error('x'),
  circular,
  accessor: {
    get a() {
      return 1;
    },
  },
  notANumber: Number.NaN,
  infinity: Number.POSITIVE_INFINITY,
  sparseArray: (() => {
    const a = [1];
    a[2] = 2;
    return a;
  })(),
  protoKey: JSON.parse('{"__proto__": {"polluted": true}}'),
  tooDeep: top,
  symbolKey: { [Symbol('k')]: 1 },
};

for (const [name, value] of Object.entries(accepted)) {
  test(`assertPlain accepts ${name}`, () => {
    assert.doesNotThrow(() => assertPlain(value));
  });
}

for (const [name, value] of Object.entries(rejected)) {
  test(`assertPlain rejects ${name}`, () => {
    assert.throws(
      () => assertPlain(value),
      (error) => error.code === 'not_plain' && typeof error.details.path === 'string',
    );
  });
}

test('the error names the path of the bad value', () => {
  assert.throws(
    () => assertPlain({ a: [1, { b: () => 1 }] }),
    (error) => error.details.path === '$.a[1].b',
  );
});
