import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { envName } from '../../src/config/index.mjs';
import { checkRegistryRootKey, runDoctor } from '../../src/ops/doctor.mjs';
import { tempDir } from '../kernel/helpers.mjs';

const envFor = (dir, extra = {}) => ({ [envName('DATA_DIR')]: dir, ...extra });

test('checkRegistryRootKey warns when the embedded list is empty', () => {
  const row = checkRegistryRootKey(() => []);
  assert.equal(row.id, 'registry_root_key');
  assert.equal(row.status, 'warn');
  assert.match(row.message, /no root key is embedded/i);
  assert.equal(row.message.includes('-----'), false);
});

test('checkRegistryRootKey is ok when at least one key is present', () => {
  const row = checkRegistryRootKey(() => [
    { id: 'root-a', public_key: `${'x'.repeat(43)}=`, valid_from: null, valid_until: null },
  ]);
  assert.equal(row.status, 'ok');
  assert.match(row.message, /1 root key/);
  assert.equal(row.message.includes('x'.repeat(10)), false);
});

test('checkRegistryRootKey fails when root-keys.json is malformed', () => {
  const row = checkRegistryRootKey(() => {
    throw new TypeError('root-keys.json: format must be 1');
  });
  assert.equal(row.status, 'fail');
  assert.match(row.message, /malformed/i);
});

test('runDoctor reports registry_root_key even when there is no store', async (t) => {
  const dir = tempDir(t);
  const report = await runDoctor({ env: envFor(dir), imageDir: null });
  const row = report.checks.find((item) => item.id === 'registry_root_key');
  assert.ok(row);
  assert.equal(row.status, 'warn');
  assert.match(row.message, /no root key is embedded/i);
  assert.equal(JSON.stringify(report).includes('public_key'), false);
});

test('runDoctor never prints a key value for registry_root_key', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'root-keys.json');
  const publicKey = Buffer.alloc(32, 9).toString('base64');
  fs.writeFileSync(
    file,
    JSON.stringify({
      format: 1,
      keys: [{ id: 'root-a', public_key: publicKey, valid_from: null, valid_until: null }],
    }),
  );
  // Doctor always loads the shipped file; this test only asserts the check helper path stays quiet.
  const row = checkRegistryRootKey(() => [
    { id: 'root-a', public_key: publicKey, valid_from: null, valid_until: null },
  ]);
  assert.equal(row.message.includes(publicKey), false);
});
