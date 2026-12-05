import assert from 'node:assert/strict';
import test from 'node:test';
import { decideBoot } from '../../src/database/boot-decision.mjs';

test('decideBoot table covers wiped volume, setup, normal, recover, postgres and degraded', () => {
  assert.deepEqual(
    decideBoot({
      firstInstall: true,
      connectionFile: true,
      fileTargetGeneration: 3,
      record: null,
    }),
    {
      action: 'refuse_wiped_volume',
      reason: 'the configured database already holds a system generation but this volume has no boot record',
    },
  );
  assert.deepEqual(decideBoot({ firstInstall: true, connectionFile: true, record: null }), { action: 'setup' });
  assert.deepEqual(decideBoot({ firstInstall: true, record: null }), { action: 'setup' });
  assert.deepEqual(decideBoot({ firstInstall: false, record: { provider: 'sqlite', state: 'active' } }), {
    action: 'normal',
  });
  assert.deepEqual(decideBoot({ firstInstall: false, record: { provider: 'sqlite', state: 'migrating' } }), {
    action: 'recover_cutover',
  });
  assert.deepEqual(
    decideBoot({ firstInstall: false, record: { provider: 'sqlite', state: 'active' }, candidate: true }),
    { action: 'recover_cutover' },
  );
  assert.deepEqual(decideBoot({ firstInstall: false, record: { provider: 'postgres', state: 'active' } }), {
    action: 'postgres',
  });
  assert.deepEqual(
    decideBoot({
      firstInstall: false,
      record: { provider: 'postgres', state: 'active' },
      activeReachable: false,
    }),
    { action: 'degraded', reason: 'database_unreachable' },
  );
  assert.equal(
    decideBoot({ firstInstall: false, record: { provider: 'postgres', state: 'retired' } }).action,
    'refuse',
  );
});
