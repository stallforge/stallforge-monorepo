import assert from 'node:assert/strict';
import test from 'node:test';
import { uuidv7 } from '../src/ids.mjs';

test('an id has the version 7 and variant bits', () => {
  assert.match(uuidv7(), /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('ids made quickly in a row strictly increase as text', () => {
  const ids = Array.from({ length: 5000 }, () => uuidv7());
  for (let i = 1; i < ids.length; i += 1) assert.ok(ids[i - 1] < ids[i], `${ids[i - 1]} then ${ids[i]}`);
  assert.equal(new Set(ids).size, ids.length);
});

test('the first 48 bits are the millisecond clock and a backward clock does not break the order', () => {
  const later = uuidv7(Date.now() + 10_000);
  const earlier = uuidv7(Date.now());
  assert.ok(earlier > later);
  const hex = later.replaceAll('-', '').slice(0, 12);
  assert.ok(Number.parseInt(hex, 16) > Date.now());
});
