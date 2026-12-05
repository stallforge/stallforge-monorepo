import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { capabilitiesHash, createPluginRegistry, STATES } from '../../src/loader/registry.mjs';
import { makeParts } from './helpers.mjs';

const manifest = (over = {}) => ({ name: 'p', version: '1.0.0', capabilities: ['events:emit', 'data:own'], ...over });
const record = (over = {}) => ({
  name: 'p',
  version: '1.0.0',
  type: 'example',
  trust: 'reviewed',
  source: 'data',
  dir: 'p',
  required: false,
  state: 'active',
  ...over,
});

describe('registry', () => {
  let parts;
  let registry;
  beforeEach(async () => {
    parts = await makeParts();
    registry = createPluginRegistry({ store: parts.store, audit: parts.audit });
  });
  afterEach(async () => {
    await parts.close();
  });

  it('hashes the sorted capabilities and domains, so order does not matter and an addition does', () => {
    const base = capabilitiesHash(manifest());
    assert.equal(base, capabilitiesHash(manifest({ capabilities: ['data:own', 'events:emit'] })));
    assert.notEqual(base, capabilitiesHash(manifest({ capabilities: ['data:own'] })));
    assert.notEqual(base, capabilitiesHash(manifest({ network: { domains: ['api.example.test'] } })));
    assert.deepEqual([...STATES].sort(), [
      'active',
      'awaiting_approval',
      'deactivated',
      'dormant',
      'installed',
      'refused',
    ]);
  });

  it('writes a row and one audit entry per change of state, reason or version, not per boot', async () => {
    assert.equal(await registry.save(record()), true);
    assert.equal(await registry.save(record()), false);
    assert.equal(
      await registry.save(record({ state: 'refused', reasonCode: 'scan_failed', reason: 'plugin p: failed' })),
      true,
    );
    assert.equal(
      await registry.save(record({ state: 'refused', reasonCode: 'scan_failed', reason: 'plugin p: failed' })),
      false,
    );
    assert.deepEqual(
      [
        (await parts.audit.list({ action: 'plugin.activate' })).length,
        (await parts.audit.list({ action: 'plugin.refuse' })).length,
      ],
      [1, 1],
    );
    const row = await registry.get('p');
    assert.deepEqual([row.state, row.reason_code, row.required], ['refused', 'scan_failed', 0]);
  });

  it('records an approval once, keyed by version and capabilities hash, and marks a passed suite without clearing it', async () => {
    const first = await parts.store.transaction((tx) =>
      registry.recordApproval(tx, { manifest: manifest(), approvedBy: 'operator' }),
    );
    const again = await parts.store.transaction((tx) =>
      registry.recordApproval(tx, { manifest: manifest(), approvedBy: 'operator' }),
    );
    assert.deepEqual([first.created, again.created, again.id === first.id], [true, false, true]);
    assert.equal((await parts.audit.list({ action: 'plugin.approve' })).length, 1);
    assert.equal((await registry.approvalFor('p', '1.0.0', first.capabilitiesHash)).suite_passed, 0);
    await parts.store.transaction((tx) =>
      registry.recordApproval(tx, { manifest: manifest(), approvedBy: 'operator', suitePassed: true }),
    );
    await parts.store.transaction((tx) =>
      registry.recordApproval(tx, { manifest: manifest(), approvedBy: 'operator' }),
    );
    assert.equal((await registry.approvalFor('p', '1.0.0', first.capabilitiesHash)).suite_passed, 1);
    assert.equal(await registry.approvalFor('p', '1.0.1', first.capabilitiesHash), null);
    assert.equal(
      await registry.approvalFor('p', '1.0.0', capabilitiesHash(manifest({ capabilities: ['data:own'] }))),
      null,
    );
  });
});
