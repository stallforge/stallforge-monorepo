import assert from 'node:assert/strict';
import test from 'node:test';
import { EXIT } from '../src/runtime/exit-codes.mjs';
import { assertNodeSupported, assessNode, compareVersions, NODE_FLOOR } from '../src/runtime/node-policy.mjs';

test('versions compare by number and the floor reports the child-process path as disabled', () => {
  assert.deepEqual(
    [compareVersions('24.9.0', '24.15.0'), compareVersions('26.0.0', '24.15.3'), compareVersions('24.15.0', '24.15.0')],
    [-1, 1, 0],
  );
  const floor = assessNode({ version: NODE_FLOOR, bun: null });
  assert.deepEqual([floor.supported, floor.disabled.map((item) => item.feature)], [true, ['child-process-plugins']]);
  assert.match(floor.disabled[0].reason, /25\.0\.0|Node 25/);
  assert.match(floor.disabled[0].reason, /permission model|network access denied/);
  assert.match(floor.disabled[0].reason, /official and reviewed/);
  assert.deepEqual(assessNode({ version: '26.13.0', bun: null }).disabled, []);
});

test('an old Node, Bun and an odd line are reported, the running Node passes, exit codes are fixed', () => {
  const old = assessNode({ version: '24.14.1', bun: null });
  assert.equal(old.supported, false);
  assert.match(old.notes.join(' '), /older than the supported floor/);
  assert.throws(() => assertNodeSupported({ version: '24.14.1', bun: null }), /unsupported runtime/);
  const bun = assessNode({ version: '26.13.0', bun: '1.4.5' });
  assert.deepEqual(
    [bun.runtime, bun.supported, bun.disabled.some((item) => item.feature === 'bun')],
    ['bun', false, true],
  );
  const odd = assessNode({ version: '25.1.0', bun: null });
  assert.deepEqual([odd.supported, odd.lts, odd.notes.length], [true, false, 1]);
  assert.equal(assertNodeSupported().supported, true);
  assert.deepEqual(EXIT, { ok: 0, failure: 1, config: 2 });
});
