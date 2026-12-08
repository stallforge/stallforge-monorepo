import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError } from '../../src/auth/errors.mjs';
import { createIdentities } from '../../src/auth/identities.mjs';
import {
  detectPasswordHashFormat,
  importPasswordRows,
  parseImportFile,
  prepareImportedHash,
} from '../../src/auth/password-import.mjs';
import { createAuthService } from '../../src/auth/service.mjs';
import { argon2Available, hashPassword, parseHash } from '../../src/crypto/password.mjs';
import { addUser, makeBase } from './helpers.mjs';

const noArgon = argon2Available() ? false : 'not run: crypto.argon2 is not available on this Node';
const PASS = 'ImportPass-ok1';

test('detects argon2id PHC', {
  skip: noArgon,
}, async () => {
  const hash = await hashPassword(PASS);
  assert.equal(detectPasswordHashFormat(hash), 'argon2id');
  assert.equal(prepareImportedHash(hash).algorithm, 'argon2id');
});

test('detects scrypt PHC', {
  skip: noArgon,
}, async () => {
  const hash = await hashPassword(PASS, { algorithm: 'scrypt' });
  assert.equal(detectPasswordHashFormat(hash), 'scrypt');
  assert.equal(prepareImportedHash(hash).algorithm, 'scrypt');
});

test('refuses bcrypt with unsupported_format', () => {
  const hash = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
  assert.equal(detectPasswordHashFormat(hash), 'bcrypt');
  assert.throws(
    () => prepareImportedHash(hash),
    (error) =>
      error instanceof AuthError &&
      error.code === 'auth_password_policy' &&
      error.details.reason === 'unsupported_format',
  );
});

test('refuses unsupported formats', () => {
  assert.equal(detectPasswordHashFormat('plaintext'), 'unsupported');
  assert.throws(
    () => prepareImportedHash('$unknown$x'),
    (error) => error instanceof AuthError && error.details.reason === 'unsupported_format',
  );
});

test('rehash success: scrypt import converts to argon2id on first sign-in', {
  skip: noArgon,
}, async () => {
  const base = await makeBase();
  try {
    const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable: async () => {} });
    const scrypt = await hashPassword(PASS, { algorithm: 'scrypt' });
    const result = await importPasswordRows(
      [{ email: 'import@example.invalid', display_name: 'Import', hash: scrypt }],
      {
        store: base.store,
        identities,
        audit: base.audit,
        actor: { type: 'system' },
        requestId: 'imp-1',
      },
    );
    assert.equal(result.created, 1);
    const before = await base.store.get(`SELECT hash, algorithm FROM credentials WHERE kind = 'password'`);
    assert.equal(before.algorithm, 'scrypt');
    const auth = createAuthService({
      store: base.store,
      audit: base.audit,
      clock: base.clock.now,
      publicUrl: 'https://shop.example.invalid',
      beforeDisable: async () => {},
    });
    const session = await auth.signIn({
      email: 'import@example.invalid',
      password: PASS,
      ip: '203.0.113.9',
      requestId: 's1',
    });
    assert.ok(session.token);
    const after = await base.store.get(`SELECT hash, algorithm FROM credentials WHERE kind = 'password'`);
    assert.equal(after.algorithm, 'argon2id');
    assert.match(after.hash, /^\$argon2id\$/);
    assert.notEqual(after.hash, before.hash);
  } finally {
    await base.close();
  }
});

test('wrong password does not rehash', {
  skip: noArgon,
}, async () => {
  const base = await makeBase();
  try {
    const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable: async () => {} });
    const scrypt = await hashPassword(PASS, { algorithm: 'scrypt' });
    await importPasswordRows([{ email: 'import@example.invalid', display_name: 'Import', hash: scrypt }], {
      store: base.store,
      identities,
      actor: { type: 'system' },
      requestId: 'imp-2',
    });
    const before = await base.store.get(`SELECT hash FROM credentials WHERE kind = 'password'`);
    const auth = createAuthService({
      store: base.store,
      audit: base.audit,
      clock: base.clock.now,
      publicUrl: 'https://shop.example.invalid',
      beforeDisable: async () => {},
    });
    await assert.rejects(() =>
      auth.signIn({
        email: 'import@example.invalid',
        password: 'wrong-password-xx',
        ip: '203.0.113.9',
        requestId: 's2',
      }),
    );
    const after = await base.store.get(`SELECT hash, algorithm FROM credentials WHERE kind = 'password'`);
    assert.equal(after.hash, before.hash);
    assert.equal(after.algorithm, 'scrypt');
  } finally {
    await base.close();
  }
});

test('second sign-in uses the new argon2id hash only', {
  skip: noArgon,
}, async () => {
  const base = await makeBase();
  try {
    const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable: async () => {} });
    const scrypt = await hashPassword(PASS, { algorithm: 'scrypt' });
    await importPasswordRows([{ email: 'import@example.invalid', display_name: 'Import', hash: scrypt }], {
      store: base.store,
      identities,
      actor: { type: 'system' },
      requestId: 'imp-3',
    });
    const auth = createAuthService({
      store: base.store,
      audit: base.audit,
      clock: base.clock.now,
      publicUrl: 'https://shop.example.invalid',
      beforeDisable: async () => {},
    });
    await auth.signIn({
      email: 'import@example.invalid',
      password: PASS,
      ip: '203.0.113.9',
      requestId: 's3a',
    });
    const mid = await base.store.get(`SELECT hash FROM credentials WHERE kind = 'password'`);
    assert.equal(parseHash(mid.hash).algorithm, 'argon2id');
    const again = await auth.signIn({
      email: 'import@example.invalid',
      password: PASS,
      ip: '203.0.113.9',
      requestId: 's3b',
    });
    assert.ok(again.token);
    const end = await base.store.get(`SELECT hash FROM credentials WHERE kind = 'password'`);
    assert.equal(end.hash, mid.hash);
  } finally {
    await base.close();
  }
});

test('MFA still required after import when a factor is active', {
  skip: noArgon,
}, async () => {
  const base = await makeBase();
  try {
    const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable: async () => {} });
    const argon = await hashPassword(PASS);
    await importPasswordRows([{ email: 'mfa@example.invalid', display_name: 'Mfa', hash: argon }], {
      store: base.store,
      identities,
      actor: { type: 'system' },
      requestId: 'imp-4',
    });
    const mfa = {
      hasActiveFactor: async () => true,
      createChallenge: async () => ({
        challenge: 'challenge-token-xxxxxxxx',
        expiresAt: new Date(base.clock.now().getTime() + 60_000),
      }),
      requiredFor: async () => false,
    };
    const auth = createAuthService({
      store: base.store,
      audit: base.audit,
      clock: base.clock.now,
      publicUrl: 'https://shop.example.invalid',
      beforeDisable: async () => {},
      mfa,
    });
    const result = await auth.signIn({
      email: 'mfa@example.invalid',
      password: PASS,
      ip: '203.0.113.9',
      requestId: 's4',
    });
    assert.ok(result.mfa?.challenge);
    assert.equal(result.token, undefined);
  } finally {
    await base.close();
  }
});

test('parseImportFile enforces size and row caps', () => {
  assert.throws(
    () => parseImportFile('not-json'),
    (error) => error instanceof AuthError,
  );
  assert.throws(
    () => parseImportFile(JSON.stringify([{ email: 'a@b.c' }]), { maxBytes: 2 }),
    (error) => error.message.includes('bytes'),
  );
  assert.throws(
    () => parseImportFile(JSON.stringify(Array.from({ length: 3 }, () => ({}))), { maxRows: 2 }),
    (error) => error.message.includes('rows'),
  );
});

test('import skips existing emails and continues after a bad row', {
  skip: noArgon,
}, async () => {
  const base = await makeBase();
  try {
    const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable: async () => {} });
    await addUser({ store: base.store, identities }, { email: 'exists@example.invalid' });
    const good = await hashPassword(PASS);
    const result = await importPasswordRows(
      [
        { email: 'exists@example.invalid', display_name: 'X', hash: good },
        { email: 'bad@example.invalid', display_name: 'Y', hash: 'not-a-hash' },
        { email: 'new@example.invalid', display_name: 'Z', hash: good },
      ],
      { store: base.store, identities, actor: { type: 'system' }, requestId: 'imp-5' },
    );
    assert.equal(result.created, 1);
    assert.deepEqual(result.skipped, ['exists@example.invalid']);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0].email, 'bad@example.invalid');
  } finally {
    await base.close();
  }
});
