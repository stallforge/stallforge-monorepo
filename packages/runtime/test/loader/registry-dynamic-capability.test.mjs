import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilitiesHash, createPluginRegistry } from '../../src/loader/registry.mjs';
import { makeParts } from './helpers.mjs';

test('adding network:fetch_dynamic changes capabilitiesHash and requires re-approval', async (t) => {
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  const registry = createPluginRegistry({ store: parts.store, audit: parts.audit });

  const approvedManifest = {
    name: 'hooks',
    version: '1.0.0',
    capabilities: ['data:own', 'network:fetch'],
    network: { domains: ['api.example.test'] },
  };
  const nextManifest = {
    ...approvedManifest,
    capabilities: ['data:own', 'network:fetch', 'network:fetch_dynamic'],
  };

  const beforeHash = capabilitiesHash(approvedManifest);
  const afterHash = capabilitiesHash(nextManifest);
  assert.notEqual(beforeHash, afterHash);

  await parts.store.transaction((tx) =>
    registry.recordApproval(tx, { manifest: approvedManifest, approvedBy: 'admin' }),
  );

  assert.ok(await registry.approvalFor('hooks', '1.0.0', beforeHash));
  assert.equal(await registry.approvalFor('hooks', '1.0.0', afterHash), null);
});
