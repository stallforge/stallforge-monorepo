import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { ensureDefaultScope, listScopes } from '../../src/tenancy/default-scope.mjs';
import { createTenancy } from '../../src/tenancy/mode.mjs';

async function env(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const tenancy = createTenancy({ store, settings, audit, ...options });
  return { store, settings, audit, tenancy, actor: { type: 'staff', id: 'owner' } };
}

test('tenancy mode defaults to 1 and refuses higher modes', async (t) => {
  const { tenancy, actor } = await env(t);
  assert.equal(await tenancy.mode(), 1);
  await tenancy.setMode(1, { actor });
  await assert.rejects(
    () => tenancy.setMode(2, { actor }),
    (e) => e.code === 'precondition_failed',
  );
});

test('mode 1 cannot provision extra tenants or stores', async (t) => {
  const { store, settings, tenancy, actor } = await env(t);
  const scope = await ensureDefaultScope(store, { settings, actor });
  await assert.rejects(
    () => store.transaction((tx) => tenancy.provisionTenant(tx, { name: 'Other', actor })),
    (e) => e.code === 'precondition_failed',
  );
  await assert.rejects(
    () => store.transaction((tx) => tenancy.provisionStore(tx, { tenantId: scope.tenant, name: 'Other', actor })),
    (e) => e.code === 'precondition_failed',
  );
});

test('unlockForTests allows modes and provisioning only when NODE_ENV is test', async (t) => {
  assert.throws(
    () =>
      createTenancy({
        store: {},
        settings: {},
        unlockForTests: true,
        env: { NODE_ENV: 'production' },
      }),
    (e) => e.code === 'precondition_failed',
  );
  const { store, settings, tenancy, actor } = await env(t, {
    unlockForTests: true,
    env: { NODE_ENV: 'test' },
  });
  await ensureDefaultScope(store, { settings, actor });
  await tenancy.setMode(2, { actor });
  assert.equal(await tenancy.mode(), 2);
  const extra = await store.transaction((tx) => tenancy.provisionTenant(tx, { name: 'Second', actor }));
  await store.transaction((tx) => tenancy.provisionStore(tx, { tenantId: extra.id, name: 'Shop', actor }));
  assert.equal((await listScopes(store)).length, 3);
});
