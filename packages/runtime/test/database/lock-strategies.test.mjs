// Lock strategy helpers: no database required.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  lockKeyFor,
  resolveTimeouts,
  strategyFor,
  TIMEOUT_CAPS,
  TIMEOUT_DEFAULTS,
} from '../../src/store/lock-strategies.mjs';

test('lockKeyFor is stable, differs per namespace, and is a signed 64-bit decimal text', () => {
  const a = lockKeyFor('core');
  const b = lockKeyFor('postgres');
  assert.equal(a, lockKeyFor('core'));
  assert.notEqual(a, b);
  assert.match(a, /^-?\d+$/);
  const value = BigInt(a);
  assert.ok(value >= -(2n ** 63n) && value < 2n ** 63n);
});

test('resolveTimeouts returns defaults, applies layers, and refuses bad values', () => {
  assert.deepEqual(resolveTimeouts(), { ...TIMEOUT_DEFAULTS });
  assert.deepEqual(resolveTimeouts({ lockTimeoutMs: 100 }, { statementTimeoutMs: 200 }), {
    lockTimeoutMs: 100,
    statementTimeoutMs: 200,
  });
  for (const bad of [0, 1.5, TIMEOUT_CAPS.lockTimeoutMs + 1]) {
    assert.throws(
      () => resolveTimeouts({ lockTimeoutMs: bad }),
      (error) => error.code === 'migration_invalid',
    );
  }
  assert.throws(
    () => resolveTimeouts({ statementTimeoutMs: TIMEOUT_CAPS.statementTimeoutMs + 1 }),
    (error) => error.code === 'migration_invalid',
  );
});

test('strategyFor picks by store kind, honors a request, and refuses an unknown name', () => {
  assert.equal(strategyFor({ kind: 'postgres' }).name, 'pg-xact');
  assert.equal(strategyFor({ kind: 'sqlite' }).name, 'sqlite-row');
  assert.equal(strategyFor({}, 'pg-xact').name, 'pg-xact');
  assert.throws(
    () => strategyFor({}, 'nope'),
    (error) => error.code === 'migration_invalid',
  );
});
