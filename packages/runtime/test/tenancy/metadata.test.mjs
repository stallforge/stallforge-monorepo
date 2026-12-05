import assert from 'node:assert/strict';
import test from 'node:test';
import { checkMetadata } from '../../src/tenancy/metadata.mjs';

test('checkMetadata accepts a plugin key and refuses foreign or hostile values', () => {
  assert.deepEqual(checkMetadata('myplugin', { myplugin: { a: 1 } }), { myplugin: { a: 1 } });
  assert.throws(
    () => checkMetadata('myplugin', null),
    (e) => e.code === 'bad_metadata',
  );
  assert.throws(
    () => checkMetadata('myplugin', { 'bad key': 1 }),
    (e) => e.code === 'bad_metadata',
  );
  assert.throws(
    () => checkMetadata('myplugin', { other: { a: 1 } }),
    (e) => e.code === 'bad_metadata',
  );
  assert.throws(
    () => checkMetadata('myplugin', { myplugin: { __proto__: { x: 1 } } }),
    (e) => e.code === 'bad_metadata',
  );
  const big = { myplugin: { text: 'x'.repeat(20_000) } };
  assert.throws(
    () => checkMetadata('myplugin', big),
    (e) => e.code === 'bad_metadata',
  );
});
