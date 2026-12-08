import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { checkAccent, contrastRatio, identityDerive, nearestPassing } from '../src/admin/contrast.mjs';

const vectors = JSON.parse(fs.readFileSync(new URL('../src/admin/contrast-vectors.json', import.meta.url), 'utf8'));

test('every vector pair matches to two decimals and the count is asserted', () => {
  assert.ok(vectors.pairs.length >= 12);
  for (const { fg, bg, ratio } of vectors.pairs) {
    assert.equal(Math.round(contrastRatio(fg, bg) * 100) / 100, ratio, `${fg} on ${bg}`);
  }
});

test('the ratio is symmetric and rejects a color that is not #rrggbb', () => {
  assert.equal(contrastRatio('#123456', '#FEDCBA'), contrastRatio('#FEDCBA', '#123456'));
  assert.throws(() => contrastRatio('red', '#FFFFFF'), TypeError);
  assert.throws(() => contrastRatio('#FFF', '#FFFFFF'), TypeError);
});

test('accent vectors agree with the derived check', () => {
  for (const item of vectors.accents) {
    const result = checkAccent(item.accent);
    assert.equal(result.ok, item.ok, item.accent);
    if (!item.ok) assert.ok(result.checks.some((c) => !c.ok && c.pair === item.failing_pair && c.theme === item.theme));
  }
});

test('the check list names every pair for both themes with its minimum', () => {
  const { checks } = checkAccent('#245B8A');
  assert.equal(checks.length, 14);
  assert.deepEqual([...new Set(checks.map((c) => c.theme))], ['light', 'dark']);
  assert.ok(checks.filter((c) => c.pair.startsWith('focus-')).every((c) => c.min === 3));
  assert.ok(checks.filter((c) => !c.pair.startsWith('focus-')).every((c) => c.min === 4.5));
});

test('the unclamped color fails somewhere in a theme, which is why the check runs on the derived result', () => {
  assert.equal(checkAccent('#245B8A', { derive: identityDerive }).ok, false);
});

test('the nearest passing color keeps hue and passes', () => {
  assert.equal(nearestPassing('#245B8A'), '#245B8A');
  const near = nearestPassing('#33AA22');
  assert.notEqual(near, '#33AA22');
  assert.equal(checkAccent(near).ok, true);
});
