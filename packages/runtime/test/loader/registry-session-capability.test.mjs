import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilitiesHash, createPluginRegistry } from '../../src/loader/registry.mjs';
import { makeParts } from './helpers.mjs';

test('adding sessions:customer changes capabilitiesHash and requires re-approval', async (t) => {
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  const registry = createPluginRegistry({ store: parts.store, audit: parts.audit });

  const approvedManifest = {
    name: 'accounts',
    version: '1.0.0',
    capabilities: ['data:own', 'crypto:use'],
  };
  const nextManifest = {
    name: 'accounts',
    version: '1.0.0',
    capabilities: ['data:own', 'crypto:use', 'sessions:customer'],
  };

  const beforeHash = capabilitiesHash(approvedManifest);
  const afterHash = capabilitiesHash(nextManifest);
  assert.notEqual(beforeHash, afterHash);

  await parts.store.transaction((tx) =>
    registry.recordApproval(tx, { manifest: approvedManifest, approvedBy: 'admin' }),
  );

  assert.ok(await registry.approvalFor('accounts', '1.0.0', beforeHash));
  assert.equal(await registry.approvalFor('accounts', '1.0.0', afterHash), null);
});
