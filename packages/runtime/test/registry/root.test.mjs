import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadRootKeys } from '../../src/registry/root.mjs';

const shipped = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/registry/root-keys.json');

function rawPublicBase64() {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  return Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
}

function writeTemp(data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'root-keys-'));
  const file = path.join(dir, 'root-keys.json');
  fs.writeFileSync(file, `${JSON.stringify(data)}\n`);
  return file;
}

test('shipped root-keys.json loads as a frozen list', () => {
  // Count is not pinned: maintainers add the first key in a later action and this test must stay green.
  const keys = loadRootKeys();
  assert.ok(Object.isFrozen(keys));
  assert.ok(Array.isArray(keys));
  const raw = JSON.parse(fs.readFileSync(shipped, 'utf8'));
  assert.equal(raw.format, 1);
  assert.deepEqual(raw.keys, []);
});

test('empty list file returns an empty frozen array', () => {
  const file = writeTemp({ format: 1, keys: [] });
  const keys = loadRootKeys(file);
  assert.deepEqual(keys, []);
  assert.ok(Object.isFrozen(keys));
});

test('one good key returns a frozen entry', () => {
  const public_key = rawPublicBase64();
  const file = writeTemp({
    format: 1,
    keys: [{ id: 'root-a', public_key, valid_from: '2026-01-01T00:00:00.000Z', valid_until: null }],
  });
  const keys = loadRootKeys(file);
  assert.equal(keys.length, 1);
  assert.ok(Object.isFrozen(keys[0]));
  assert.equal(keys[0].id, 'root-a');
  assert.equal(keys[0].public_key, public_key);
});

test('four keys throw TypeError', () => {
  const keys = Array.from({ length: 4 }, (_, i) => ({
    id: `root-${i}`,
    public_key: rawPublicBase64(),
  }));
  const file = writeTemp({ format: 1, keys });
  assert.throws(() => loadRootKeys(file), TypeError);
});

test('bad id throws TypeError', () => {
  const file = writeTemp({
    format: 1,
    keys: [{ id: 'BAD', public_key: rawPublicBase64() }],
  });
  assert.throws(() => loadRootKeys(file), TypeError);
});

test('wrong-length public key throws TypeError', () => {
  const file = writeTemp({
    format: 1,
    keys: [{ id: 'root-a', public_key: Buffer.alloc(16).toString('base64') }],
  });
  assert.throws(() => loadRootKeys(file), TypeError);
});

test('root.mjs does not read process.env', () => {
  const text = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/registry/root.mjs'),
    'utf8',
  );
  assert.equal(text.includes('process.env'), false);
});
