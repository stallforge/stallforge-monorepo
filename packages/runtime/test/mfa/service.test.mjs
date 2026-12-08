import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createIdentities } from '../../src/auth/identities.mjs';
import { decodeBase32 } from '../../src/mfa/base32.mjs';
import { createMfa } from '../../src/mfa/service.mjs';
import { hotp, stepAt } from '../../src/mfa/totp.mjs';
import { Keyring } from '../../src/secrets/keyring.mjs';
import { createVault } from '../../src/secrets/vault.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';

async function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mfa-svc-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  const audit = createAudit({ store });
  const vault = createVault({ keyring: new Keyring({ id: 'k1', key: crypto.randomBytes(32) }) });
  const clock = { at: Date.parse('2030-01-01T00:00:00.000Z'), now: () => new Date(clock.at) };
  const identities = createIdentities({ audit, clock: clock.now, beforeDisable: async () => {} });
  const mfa = createMfa({
    store,
    vault,
    audit,
    clock: clock.now,
    issuer: async () => 'Demo Store',
  });
  const credential = await identities.prepareCredential('Correct-Horse-Battery-Staple-9');
  const identity = await store.transaction((tx) =>
    identities.create(tx, {
      email: 'staff@example.invalid',
      displayName: 'Staff',
      actorType: 'staff',
      credential,
      actor: { type: 'system' },
      requestId: 'seed',
    }),
  );
  return {
    store,
    vault,
    mfa,
    identity,
    clock,
    async close() {
      await audit.close();
      await store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('begin, confirm, challenge create and consume', async () => {
  const t = await world();
  try {
    const started = await t.mfa.begin(t.identity.id);
    assert.match(started.secret, /^[A-Z2-7]+$/);
    assert.match(started.otpauth_uri, /^otpauth:\/\/totp\//);
    const key = decodeBase32(started.secret);
    const code = hotp(key, stepAt(t.clock.at));
    const confirmed = await t.mfa.confirm(t.identity.id, code);
    assert.equal(confirmed.recovery_codes.length, 10);
    assert.equal((await t.mfa.status(t.identity.id)).enrolled, true);

    const challenge = await t.store.transaction((tx) => t.mfa.createChallenge(tx, t.identity.id));
    assert.match(challenge.challenge, /^[A-Za-z0-9_-]{43}$/);
    const consumed = await t.mfa.consumeChallenge(challenge.challenge);
    assert.equal(consumed.identityId, t.identity.id);

    const dump = JSON.stringify({
      secrets: await t.store.all('SELECT owner, name, ciphertext FROM secrets'),
      factors: await t.store.all('SELECT * FROM mfa_factors'),
    });
    assert.ok(!dump.includes(started.secret));
  } finally {
    await t.close();
  }
});

test('parallel verification of the same code accepts at most one', async () => {
  const t = await world();
  try {
    const started = await t.mfa.begin(t.identity.id);
    const key = decodeBase32(started.secret);
    const code = hotp(key, stepAt(t.clock.at));
    await t.mfa.confirm(t.identity.id, code);
    const next = hotp(key, stepAt(t.clock.at) + 1);
    t.clock.at += 30_000;
    const results = await Promise.allSettled([
      (async () => {
        const check = await t.mfa.verifyTotpCode(t.identity.id, next);
        assert.equal(check.ok, true);
        return t.store.transaction(async (tx) => t.mfa.acceptTotp(tx, t.identity.id, check.step));
      })(),
      (async () => {
        const check = await t.mfa.verifyTotpCode(t.identity.id, next);
        assert.equal(check.ok, true);
        return t.store.transaction(async (tx) => t.mfa.acceptTotp(tx, t.identity.id, check.step));
      })(),
    ]);
    const wins = results.filter((result) => result.status === 'fulfilled' && result.value === true);
    assert.equal(wins.length, 1);
  } finally {
    await t.close();
  }
});
