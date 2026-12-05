import assert from 'node:assert/strict';
import test from 'node:test';
import { explainRange, parseRange, sdkSatisfies } from '../src/manifest/sdk-range.mjs';

test('caret ranges follow the semantic-version rules, including the zero-major cases', () => {
  assert.equal(sdkSatisfies('^0.1.0', '0.1.0'), true);
  assert.equal(sdkSatisfies('^0.1.0', '0.1.5'), true);
  assert.equal(sdkSatisfies('^0.1.0', '0.2.0'), false);
  assert.equal(sdkSatisfies('^0.1.2', '0.1.1'), false);
  assert.equal(sdkSatisfies('^1.2.0', '1.9.0'), true);
  assert.equal(sdkSatisfies('^1.2.0', '2.0.0'), false);
  assert.equal(sdkSatisfies('^1.2.0', '1.1.9'), false);
  assert.equal(sdkSatisfies('^0.0.3', '0.0.3'), true);
  assert.equal(sdkSatisfies('^0.0.3', '0.0.4'), false);
});

test('tilde, minimum and exact ranges', () => {
  assert.equal(sdkSatisfies('~0.1.0', '0.1.9'), true);
  assert.equal(sdkSatisfies('~0.1.0', '0.2.0'), false);
  assert.equal(sdkSatisfies('>=0.1.0', '0.9.0'), true);
  assert.equal(sdkSatisfies('>=1.0.0', '0.9.0'), false);
  assert.equal(sdkSatisfies('0.1.0', '0.1.0'), true);
  assert.equal(sdkSatisfies('0.1.1', '0.1.0'), false);
});

test('invalid ranges and versions are refused', () => {
  for (const range of ['^1', '1.x', 'latest', '', '^1.2.3-beta', 5, null])
    assert.throws(() => parseRange(range), TypeError);
  assert.throws(() => sdkSatisfies('^0.1.0', '0.1'), TypeError);
});

test('the explanation names both sides', () => {
  assert.equal(explainRange('^0.2.0', '0.1.0'), 'plugin needs sdk ^0.2.0 but this host runs sdk 0.1.0');
});
