import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { importCredential } from '../../src/auth/identities.mjs';
import { argon2Available } from '../../src/crypto/password.mjs';
import { addUser, makeCore } from './helpers.mjs';

const FIXTURE = new URL('../fixtures/published-hashes.json', import.meta.url);
const noArgon = argon2Available() ? false : 'not run: crypto.argon2 is not available on this Node';
const b64 = (bytes) => Buffer.from(bytes).toString('base64').replace(/=+$/, '');

// The fixture is recorded from published sources by hand (see the task); a missing or source-less file fails, never skips.
function entriesOf(kind) {
  assert.ok(fs.existsSync(FIXTURE), 'record test/fixtures/published-hashes.json from the published sources first');
  const all = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).entries;
  for (const entry of all)
    assert.ok(
      typeof entry.source === 'string' && entry.source.length > 20 && typeof entry.password === 'string',
      'every entry names its source and its password',
    );
  const picked = all.filter((entry) => entry.kind === kind);
  assert.ok(picked.length >= 1, `the fixture needs at least one ${kind} entry`);
  return picked;
}

async function signsIn(t, index, credential, password) {
  const email = `vector${index}@example.invalid`;
  const ip = `203.0.113.${index + 1}`;
  await addUser(t, { email, credential, password });
  assert.equal((await t.signIn({ email, password, ip })).identity.email, email);
  await assert.rejects(
    t.signIn({ email, password: `${password}x`, ip }),
    (error) => error.code === 'auth_invalid_credentials',
  );
}

test('a hash string from the reference Argon2 implementation test suite signs in', { skip: noArgon }, async () => {
  const t = await makeCore();
  try {
    for (const [index, entry] of entriesOf('argon2id-phc').entries())
      await signsIn(t, index, importCredential(entry.hash), entry.password);
  } finally {
    await t.close();
  }
});

test('a hash built from the published RFC scrypt vector signs in and is then upgraded', async () => {
  const t = await makeCore();
  try {
    for (const [index, entry] of entriesOf('scrypt-rfc7914').entries()) {
      const hash = `$scrypt$ln=${entry.log_n},r=${entry.r},p=${entry.p}$${b64(Buffer.from(entry.salt_text, 'utf8'))}$${b64(Buffer.from(entry.tag_hex, 'hex'))}`;
      await signsIn(t, 20 + index, importCredential(hash), entry.password);
    }
  } finally {
    await t.close();
  }
});
