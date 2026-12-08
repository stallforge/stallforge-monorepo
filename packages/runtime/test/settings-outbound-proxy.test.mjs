import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createAudit } from '../src/audit/audit.mjs';
import { envName } from '../src/config/index.mjs';
import { createOutboundProxy } from '../src/net/outbound-proxy.mjs';
import { Keyring } from '../src/secrets/keyring.mjs';
import { createVault } from '../src/secrets/vault.mjs';
import { checkValue, declaredFor } from '../src/settings/declared.mjs';
import { createSettings } from '../src/settings/settings.mjs';
import { prepareSystemStore } from '../src/store/index.mjs';

const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-proxy-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('network.outbound_proxy accepts a valid address or empty string and refuses invalid', async () => {
  const declared = declaredFor('core', null, 'network.outbound_proxy');
  assert.ok(declared);
  checkValue(declared, 'http://10.0.0.5:3128');
  checkValue(declared, '');
  assert.throws(
    () => checkValue(declared, 'http://10.0.0.5:3128/path'),
    (error) => error.code === 'settings_invalid',
  );

  const { store } = await prepareSystemStore({ dataDir: tmp() });
  const audit = createAudit({ store });
  const vault = createVault({ keyring: new Keyring({ id: 'k1', key: crypto.randomBytes(32) }) });
  const settings = createSettings({ audit, vault });
  const actor = { type: 'staff', id: 'u1' };
  await store.transaction((tx) =>
    settings.set(tx, {
      owner: 'core',
      key: 'network.outbound_proxy',
      value: 'http://10.0.0.5:3128',
      actor,
    }),
  );
  assert.equal(
    await settings.get(store, { owner: 'core', key: 'network.outbound_proxy', scope: null }),
    'http://10.0.0.5:3128',
  );
  const entries = await audit.list({ action: 'setting.change' });
  assert.ok((Array.isArray(entries) ? entries : entries.entries).length >= 1);
  await store.close();
});

test('no PROXY environment variable changes createOutboundProxy', async () => {
  const prefixed = envName('OUTBOUND_PROXY');
  const keys = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', prefixed];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) process.env[key] = 'http://evil.test:1';
  try {
    const proxy = createOutboundProxy({ read: async () => '' });
    assert.equal(await proxy.current(), null);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
