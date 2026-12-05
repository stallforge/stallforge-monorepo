import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createAudit } from '../src/audit/audit.mjs';
import { pluginSecretEnvName } from '../src/config/index.mjs';
import { importSecretsFromEnv } from '../src/secrets/env-import.mjs';
import { Keyring } from '../src/secrets/keyring.mjs';
import { createVault } from '../src/secrets/vault.mjs';
import { createSettings, scopeKey } from '../src/settings/settings.mjs';
import { prepareSystemStore } from '../src/store/index.mjs';

const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const setup = async () => {
  const { store } = await prepareSystemStore({ dataDir: tmp() });
  const audit = createAudit({ store });
  const vault = createVault({ keyring: new Keyring({ id: 'k1', key: crypto.randomBytes(32) }) });
  return { store, audit, vault, settings: createSettings({ audit, vault }) };
};
const actor = { type: 'staff', id: 'u1' };
const NEEDLE = 'secret-needle-91d4';
const stored = async (store) => JSON.stringify(await store.all('SELECT * FROM audit_log'));

test('scope keys are stable; settings are versioned per scope and read back as JSON data; bad values are refused', async () => {
  assert.deepEqual(
    [scopeKey(), scopeKey({ tenantId: 't1' }), scopeKey({ tenantId: 't1', storeId: 's1' })],
    ['platform', 'tenant:t1', 'tenant:t1/store:s1'],
  );
  assert.throws(
    () => scopeKey({ storeId: 's1' }),
    (error) => error.code === 'settings_invalid',
  );
  const { store, settings } = await setup();
  const key = { owner: 'shop-tools', key: 'theme' };
  assert.equal(await settings.get(store, key), undefined);
  assert.deepEqual(await store.transaction((tx) => settings.set(tx, { ...key, value: { color: 'blue' }, actor })), {
    version: 1,
  });
  assert.deepEqual(await store.transaction((tx) => settings.set(tx, { ...key, value: { color: 'green' }, actor })), {
    version: 2,
  });
  await store.transaction((tx) =>
    settings.set(tx, { ...key, value: 'tenant-value', scope: { tenantId: 't1' }, actor }),
  );
  assert.deepEqual(await settings.get(store, key), { color: 'green' });
  assert.equal(await settings.get(store, { ...key, scope: { tenantId: 't1' } }), 'tenant-value');
  for (const value of [undefined, () => 1, 'x'.repeat(70000)]) {
    await assert.rejects(
      store.transaction((tx) => settings.set(tx, { ...key, value, actor })),
      (error) => error.code === 'settings_invalid',
    );
  }
  await store.close();
});

test('a setting change and its audit entry commit or roll back together and the entry never holds the value', async () => {
  const { store, audit, settings } = await setup();
  await assert.rejects(
    store.transaction(async (tx) => {
      await settings.set(tx, { owner: 'core', key: 'greeting', value: NEEDLE, actor });
      throw new Error('abort');
    }),
    /abort/,
  );
  assert.deepEqual(
    [await settings.get(store, { owner: 'core', key: 'greeting' }), (await audit.list()).length],
    [undefined, 0],
  );
  await store.transaction((tx) =>
    settings.set(tx, { owner: 'core', key: 'greeting', value: NEEDLE, actor, requestId: 'req-9' }),
  );
  const [row] = await audit.list();
  assert.deepEqual(
    [row.action, row.target, row.requestId, row.details],
    ['setting.change', 'core/greeting', 'req-9', { owner: 'core', name: 'greeting', version: 1 }],
  );
  assert.ok(!(await stored(store)).includes(NEEDLE));
  await store.close();
});

test('a secret setting goes through the vault and its audit entry has no plaintext', async () => {
  const { store, audit, vault, settings } = await setup();
  assert.equal(
    (
      await store.transaction((tx) =>
        settings.setSecret(tx, { owner: 'pay-plugin', key: 'api_key', plaintext: NEEDLE, actor }),
      )
    ).keyId,
    'k1',
  );
  assert.equal(await vault.get(store, { owner: 'pay-plugin', name: 'api_key' }), NEEDLE);
  const [row] = await audit.list({ action: 'secret.change' });
  assert.deepEqual(row.details, { owner: 'pay-plugin', name: 'api_key', key_id: 'k1' });
  assert.ok(!(await stored(store)).includes(NEEDLE));
  assert.equal((await store.all('SELECT id FROM settings')).length, 0);
  await store.close();
});

test('plugin secrets are imported from the environment or a file once and never logged; collisions and misuse are refused', async () => {
  const { store, audit, vault } = await setup();
  const file = path.join(tmp(), 'token.txt');
  fs.writeFileSync(file, `${NEEDLE}-file\n`);
  const declarations = [
    { owner: 'pay-plugin', key: 'api_key' },
    { owner: 'mail-plugin', key: 'token' },
    { owner: 'other-plugin', key: 'absent' },
  ];
  const env = {
    [pluginSecretEnvName('pay-plugin', 'api_key')]: NEEDLE,
    [`${pluginSecretEnvName('mail-plugin', 'token')}_FILE`]: file,
  };
  const first = await importSecretsFromEnv({ store, vault, audit, env, declarations });
  assert.deepEqual(
    [first.imported.map((item) => item.owner).sort(), first.absent],
    [['mail-plugin', 'pay-plugin'], [{ owner: 'other-plugin', key: 'absent' }]],
  );
  assert.equal(await vault.get(store, { owner: 'mail-plugin', name: 'token' }), `${NEEDLE}-file`);
  assert.equal((await audit.list({ action: 'secret.change' })).length, 2);
  const second = await importSecretsFromEnv({ store, vault, audit, env, declarations });
  assert.deepEqual(
    [second.imported.length, second.unchanged.length, (await audit.list({ action: 'secret.change' })).length],
    [0, 2, 2],
  );
  assert.ok(!(await stored(store)).includes(NEEDLE));
  const same = [
    { owner: 'my-plugin', key: 'api_key' },
    { owner: 'my', key: 'plugin_api_key' },
  ];
  await assert.rejects(
    importSecretsFromEnv({ store, vault, audit, env: {}, declarations: same }),
    (error) => error.code === 'vault_env_ambiguous',
  );
  const one = [{ owner: 'fresh-plugin', key: 'api_key' }];
  const name = pluginSecretEnvName('fresh-plugin', 'api_key');
  for (const bad of [{ [name]: 'a', [`${name}_FILE`]: '/x' }, { [`${name}_FILE`]: path.join(tmp(), 'missing') }]) {
    await assert.rejects(
      importSecretsFromEnv({ store, vault, audit, env: bad, declarations: one }),
      (error) => error.code === 'vault_env_invalid',
    );
  }
  assert.equal((await vault.list(store, { owner: 'fresh-plugin' })).length, 0);
  await store.close();
});
