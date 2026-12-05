import assert from 'node:assert/strict';
import test from 'node:test';
import { cliVersion } from '../src/index.mjs';

test('cliVersion returns a semver string from package.json', () => {
  assert.match(cliVersion(), /^\d+\.\d+\.\d+$/);
});
