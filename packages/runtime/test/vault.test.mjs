import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { isFirstInstall, Keyring, parseKeyEntry, resolveKeyring, VaultError } from '../src/secrets/keyring.mjs';
import { createVault, decryptSecret, encryptSecret } from '../src/secrets/vault.mjs';
import { prepareSystemStore } from '../src/store/index.mjs';

const posix = process.platform === 'win32' ? 'not run: windows' : false;
const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const entry = (id) => ({ id, key: crypto.randomBytes(32) });
const text = ({ id, key }) => `${id}:${key.toString('base64')}`;
const code = (expected) => (error) => error instanceof VaultError && error.code === expected;
const NEEDLE = 'plaintext-needle-7f3a91c2';

test('the migration creates the three tables', async () => {
  const { store } = await prepareSystemStore({ dataDir: tmp() });
  const names = (await store.all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name);
  for (const name of ['secrets', 'settings', 'audit_log']) assert.ok(names.includes(name), name);
  await store.close();
});

test('key entries are strict and key material never prints', () => {
  const good = entry('k1');
  assert.equal(parseKeyEntry(text(good), 'x').id, 'k1');
  for (const bad of [
    '',
    'nocolon',
    ':abc',
    'K1:abc',
    `k1:${crypto.randomBytes(16).toString('base64')}`,
    `k1:${text(good).slice(3, -2)}`,
  ]) {
    assert.throws(() => parseKeyEntry(bad, 'setting'), code('vault_key_invalid'));
  }
  const ring = new Keyring(good, [entry('old')]);
  assert.deepEqual([ring.ids(), ring.activeId], [['k1', 'old'], 'k1']);
  assert.ok(!JSON.stringify(ring).includes(good.key.toString('base64')));
  assert.deepEqual(Object.keys(ring.describe()).sort(), ['activeId', 'generated', 'keyIds', 'source']);
  assert.throws(() => new Keyring(good, [good]), code('vault_key_invalid'));
});

test('a first install generates an owner-only key file that is never overwritten; an environment key wins; no key is an empty ring; a readable key file is refused', {
  skip: posix,
}, () => {
  const dir = path.join(tmp(), 'data');
  assert.equal(isFirstInstall(dir), true);
  const first = resolveKeyring({
    dataDir: dir,
    firstInstall: isFirstInstall(dir),
    now: () => new Date('2026-12-02T00:00:00Z'),
  });
  assert.deepEqual([first.generated, first.source, first.activeId], [true, 'file', 'k20261202']);
  const file = path.join(dir, 'master.key');
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  const written = fs.readFileSync(file, 'utf8');
  assert.match(written, /^k20261202:[A-Za-z0-9+/]{43}=\n$/);
  assert.equal(isFirstInstall(dir), false);
  const again = resolveKeyring({ dataDir: dir, firstInstall: true });
  assert.equal(again.generated, false);
  assert.equal(again.key('k20261202').toString('base64'), first.key('k20261202').toString('base64'));
  assert.equal(fs.readFileSync(file, 'utf8'), written);
  assert.equal(resolveKeyring({ masterKey: text(entry('envkey')), dataDir: dir, firstInstall: false }).source, 'env');
  fs.chmodSync(file, 0o644);
  assert.throws(() => resolveKeyring({ dataDir: dir, firstInstall: false }), code('vault_key_file_mode'));
  const bare = tmp();
  fs.writeFileSync(path.join(bare, 'other'), 'x');
  const none = resolveKeyring({ dataDir: bare, firstInstall: isFirstInstall(bare) });
  assert.deepEqual([none.size, none.activeId, fs.existsSync(path.join(bare, 'master.key'))], [0, null, false]);
  const onlyOld = resolveKeyring({ masterKeyPrevious: text(entry('old')), dataDir: bare, firstInstall: false });
  assert.deepEqual([onlyOld.activeId, onlyOld.size], [null, 1]);
});

test('sealed text has the documented format and opens independently; a moved ciphertext, a changed byte, a wrong key and an unknown key id fail', () => {
  const ring = new Keyring(entry('k1'));
  const sealed = encryptSecret({ key: ring.key('k1'), keyId: 'k1', secretId: 'one', plaintext: NEEDLE });
  assert.match(sealed, /^v1\.k1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/);
  const [, , nonce, body] = sealed.split('.');
  const raw = Buffer.from(body, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', ring.key('k1'), Buffer.from(nonce, 'base64url'), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from('one|k1'));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  assert.equal(
    Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString('utf8'),
    NEEDLE,
  );
  assert.equal(decryptSecret({ keyring: ring, secretId: 'one', sealed }), NEEDLE);
  const at = sealed.length - 10;
  const flipped = `${sealed.slice(0, at)}${sealed[at] === 'A' ? 'B' : 'A'}${sealed.slice(at + 1)}`;
  assert.throws(() => decryptSecret({ keyring: ring, secretId: 'two', sealed }), code('vault_decrypt_failed'));
  assert.throws(() => decryptSecret({ keyring: ring, secretId: 'one', sealed: flipped }), code('vault_decrypt_failed'));
  assert.throws(
    () => decryptSecret({ keyring: new Keyring(entry('k1')), secretId: 'one', sealed }),
    code('vault_decrypt_failed'),
  );
  assert.throws(
    () => decryptSecret({ keyring: new Keyring(entry('k2')), secretId: 'one', sealed }),
    code('vault_key_missing'),
  );
  assert.throws(() => decryptSecret({ keyring: ring, secretId: 'one', sealed: 'not sealed' }), code('vault_format'));
});

test('the vault stores, updates, lists and removes secrets and the database files never hold the plaintext', async () => {
  const dir = tmp();
  const { store } = await prepareSystemStore({ dataDir: dir });
  const vault = createVault({ keyring: new Keyring(entry('k1')) });
  const first = await store.transaction((tx) =>
    vault.put(tx, { owner: 'pay-plugin', name: 'api_key', plaintext: NEEDLE }),
  );
  const second = await store.transaction((tx) =>
    vault.put(tx, { owner: 'pay-plugin', name: 'api_key', plaintext: `${NEEDLE}-two` }),
  );
  assert.equal(second.id, first.id);
  assert.equal(await vault.get(store, { owner: 'pay-plugin', name: 'api_key' }), `${NEEDLE}-two`);
  assert.equal(await vault.get(store, { owner: 'pay-plugin', name: 'missing' }), null);
  const listed = await vault.list(store);
  assert.deepEqual(
    listed.map((item) => [item.owner, item.name, item.keyId]),
    [['pay-plugin', 'api_key', 'k1']],
  );
  assert.ok(!JSON.stringify([listed, await store.all('SELECT * FROM secrets')]).includes(NEEDLE));
  for (const input of [
    { owner: 'Bad', name: 'a', plaintext: 'x' },
    { owner: 'core', name: 'A', plaintext: 'x' },
    { owner: 'core', name: 'a', plaintext: '' },
    { owner: 'core', name: 'a', plaintext: 'x'.repeat(9000) },
  ]) {
    await assert.rejects(
      store.transaction((tx) => vault.put(tx, input)),
      code('vault_invalid'),
    );
  }
  await store.close();
  for (const name of fs.readdirSync(dir).filter((file) => file.startsWith('system.db'))) {
    assert.equal(fs.readFileSync(path.join(dir, name)).includes(Buffer.from(NEEDLE)), false, name);
  }
  const reopened = await prepareSystemStore({ dataDir: dir });
  assert.equal(
    await reopened.store.transaction((tx) => vault.remove(tx, { owner: 'pay-plugin', name: 'api_key' })),
    true,
  );
  assert.equal(await vault.get(reopened.store, { owner: 'pay-plugin', name: 'api_key' }), null);
  await reopened.store.close();
});

test('rotation keeps old secrets readable and writes with the active key; a missing key id or no key stops the boot check', async () => {
  const { store } = await prepareSystemStore({ dataDir: tmp() });
  const old = entry('k1');
  await store.transaction((tx) =>
    createVault({ keyring: new Keyring(old) }).put(tx, { owner: 'core', name: 'smtp', plaintext: NEEDLE }),
  );
  const rotated = createVault({ keyring: new Keyring(entry('k2'), [old]) });
  assert.equal(await rotated.get(store, { owner: 'core', name: 'smtp' }), NEEDLE);
  assert.deepEqual((await rotated.status(store)).byKeyId, { k1: 1 });
  await rotated.assertReadable(store);
  await store.transaction((tx) => rotated.put(tx, { owner: 'core', name: 'smtp', plaintext: NEEDLE }));
  assert.deepEqual((await rotated.status(store)).byKeyId, { k2: 1 });
  await assert.rejects(
    createVault({ keyring: new Keyring(entry('k3')) }).assertReadable(store),
    (error) => error.code === 'vault_key_missing' && error.message.includes('k2'),
  );
  const noKey = createVault({ keyring: new Keyring(null) });
  await assert.rejects(noKey.assertReadable(store), code('vault_key_missing'));
  await assert.rejects(
    store.transaction((tx) => noKey.put(tx, { owner: 'core', name: 'x', plaintext: 'y' })),
    code('vault_key_missing'),
  );
  await store.close();
  const empty = await prepareSystemStore({ dataDir: tmp() });
  await noKey.assertReadable(empty.store);
  await empty.store.close();
});
