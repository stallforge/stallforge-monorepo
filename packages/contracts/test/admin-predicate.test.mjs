import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluatePredicate, PREDICATE_LIMITS } from '../src/admin/predicate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vectors = JSON.parse(fs.readFileSync(path.join(root, 'src/admin/predicate-vectors.json'), 'utf8'));

test('package exports expose the predicate module and vector file', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./admin/predicate'], './src/admin/predicate.mjs');
  assert.equal(pkg.exports['./admin/predicate-vectors.json'], './src/admin/predicate-vectors.json');
});

test('predicate vector file has at least 24 cases', () => {
  assert.ok(Array.isArray(vectors.cases));
  assert.ok(vectors.cases.length >= 24);
});

test('undefined predicate is visible', () => {
  assert.equal(evaluatePredicate(undefined, { a: 1 }), true);
});

test('PREDICATE_LIMITS are frozen depth 5 and nodes 30', () => {
  assert.equal(PREDICATE_LIMITS.depth, 5);
  assert.equal(PREDICATE_LIMITS.nodes, 30);
  assert.throws(() => {
    PREDICATE_LIMITS.depth = 99;
  });
});

for (const item of vectors.cases) {
  test(`vector: ${item.name}`, () => {
    if (item.throws !== undefined) {
      assert.throws(
        () => evaluatePredicate(item.predicate, item.values ?? {}),
        (error) => {
          assert.equal(error instanceof TypeError, true);
          assert.match(String(error.message), new RegExp(item.throws, 'i'));
          return true;
        },
      );
      return;
    }
    const predicate = item.predicate === null ? undefined : item.predicate;
    assert.equal(evaluatePredicate(predicate, item.values ?? {}), item.visible);
  });
}

test('source never uses eval or Function', () => {
  const file = path.join(root, 'src/admin/predicate.mjs');
  const source = fs.readFileSync(file, 'utf8');
  assert.equal((source.match(/\beval\b|\bnew Function\b/g) ?? []).length, 0);
});
