import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveNavIcon } from '../src/kit/icon-names.ts';

test('resolveNavIcon keeps known core nav icons', () => {
  assert.equal(resolveNavIcon('home'), 'home');
  assert.equal(resolveNavIcon('puzzle'), 'puzzle');
  assert.equal(resolveNavIcon('settings'), 'settings');
});

test('resolveNavIcon falls back to circle for unknown slugs', () => {
  assert.equal(resolveNavIcon('not-a-real-icon'), 'circle');
  assert.equal(resolveNavIcon(''), 'circle');
});
