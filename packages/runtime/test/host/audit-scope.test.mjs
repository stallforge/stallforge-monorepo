import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createAuditArea } from '../../src/host/areas.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';

test('createAuditArea adds tenant and store when a scope function is given', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-scope-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const audit = createAudit({ store });
  const withScope = createAuditArea({
    audit,
    scope: () => ({ tenant: 'tenant-a', store: 'store-a' }),
  });
  await withScope.call('shop', 'record', [{ action: 'paid', details: { n: 1 } }]);
  const row = await store.get('SELECT tenant_id, store_id, action FROM audit_log ORDER BY occurred_at DESC LIMIT 1');
  assert.equal(row.tenant_id, 'tenant-a');
  assert.equal(row.store_id, 'store-a');
  assert.equal(row.action, 'plugin.paid');

  const plain = createAuditArea({ audit });
  await plain.call('shop', 'record', [{ action: 'noted' }]);
  const second = await store.get('SELECT tenant_id, store_id FROM audit_log WHERE action = ?', ['plugin.noted']);
  assert.equal(second.tenant_id, null);
  assert.equal(second.store_id, null);
});

test('platform scope on audit entries stays null', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-platform-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const audit = createAudit({ store });
  const area = createAuditArea({
    audit,
    scope: () => ({ tenant: null, store: null }),
  });
  await area.call('shop', 'record', [{ action: 'boot' }]);
  const row = await store.get('SELECT tenant_id, store_id FROM audit_log WHERE action = ?', ['plugin.boot']);
  assert.equal(row.tenant_id, null);
  assert.equal(row.store_id, null);
});
