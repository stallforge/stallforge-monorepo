import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { childPathStatus, createUnreviewedGate, UNREVIEWED_SETTING } from '../../src/child/gate.mjs';
import { CHILD_PROCESS_MIN } from '../../src/runtime/node-policy.mjs';
import { makeParts } from '../loader/helpers.mjs';

test('childPathStatus puts Node before the setting and reports machine reasons', () => {
  assert.deepEqual(childPathStatus({ version: '24.15.0', allowed: true }), {
    node_version: '24.15.0',
    node_min: CHILD_PROCESS_MIN,
    node_ok: false,
    setting_on: true,
    available: false,
    reason: 'node_too_old',
  });
  assert.equal(childPathStatus({ version: '26.13.0', allowed: false }).reason, 'setting_off');
  assert.deepEqual(childPathStatus({ version: '26.13.0', allowed: true }), {
    node_version: '26.13.0',
    node_min: CHILD_PROCESS_MIN,
    node_ok: true,
    setting_on: true,
    available: true,
    reason: null,
  });
});

test('the gate reads and writes the settings-table value at platform scope', async () => {
  const parts = await makeParts();
  const gate = createUnreviewedGate({ store: parts.store, settings: parts.settings, version: '26.13.0' });
  assert.equal((await gate.status()).setting_on, false);
  assert.equal((await gate.status()).available, false);
  await parts.store.transaction((tx) => gate.write(tx, { enabled: true, actor: { type: 'system' }, requestId: 't1' }));
  assert.equal((await gate.status()).setting_on, true);
  assert.equal((await gate.status()).available, true);
  const row = await parts.store.get(
    'SELECT scope_key, owner, setting_key, value_json FROM settings WHERE owner = ? AND setting_key = ?',
    [UNREVIEWED_SETTING.owner, UNREVIEWED_SETTING.key],
  );
  assert.equal(row.scope_key, 'platform');
  assert.equal(row.owner, 'core');
  assert.equal(row.setting_key, 'plugins.allow_unreviewed');
  assert.equal(JSON.parse(row.value_json), true);
  await parts.store.transaction((tx) => gate.write(tx, { enabled: false, actor: { type: 'system' }, requestId: 't2' }));
  assert.equal((await gate.status()).setting_on, false);
  await parts.close();
});

test('gate.mjs never reads the environment', () => {
  const text = fs.readFileSync(fileURLToPath(new URL('../../src/child/gate.mjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(text, /process\.env/);
});
