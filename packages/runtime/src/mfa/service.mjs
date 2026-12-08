// MFA enrollment, challenges, recovery codes and per-role requirement.
import crypto from 'node:crypto';
import { AuthError } from '../auth/errors.mjs';
import { hashToken, randomToken } from '../crypto/tokens.mjs';
import { newId, nowIso } from '../store/normalize.mjs';
import { decodeBase32, encodeBase32 } from './base32.mjs';
import { buildOtpauthUri } from './otpauth.mjs';
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from './recovery.mjs';
import { verifyTotp } from './totp.mjs';

const CHALLENGE_LIFE_MS = 5 * 60_000;
const CHALLENGE_MAX_ATTEMPTS = 5;
const ACCOUNT_FAIL_THRESHOLD = 10;
const ACCOUNT_LOCK_MS = 15 * 60_000;
const VAULT_OWNER = 'core';

const invalid = () => new AuthError('auth_invalid_credentials', 'Invalid credentials.');

function vaultNameFor(identityId) {
  return `mfa.${identityId}`;
}

export function createMfa({
  store,
  vault,
  audit,
  clock = () => new Date(),
  newId: makeId = newId,
  issuer = async () => 'store',
}) {
  const now = () => clock();

  async function resolveIssuer() {
    if (typeof issuer === 'function') return String((await issuer()) ?? 'store');
    return String(issuer ?? 'store');
  }

  async function factorRow(reader, identityId) {
    return reader.get('SELECT * FROM mfa_factors WHERE identity_id = ? AND kind = ?', [identityId, 'totp']);
  }

  async function loadSecret(reader, identityId) {
    return vault.get(reader, { owner: VAULT_OWNER, name: vaultNameFor(identityId) });
  }

  async function begin(identityId) {
    const existing = await factorRow(store, identityId);
    if (existing?.status === 'active') {
      throw new AuthError('auth_bad_input', 'Two-step verification is already set up.');
    }
    const secretBytes = crypto.randomBytes(20);
    const secretBase32 = encodeBase32(secretBytes);
    const identity = await store.get('SELECT email FROM identities WHERE id = ?', [identityId]);
    if (identity === null) throw new AuthError('auth_not_found', 'Identity not found.');
    const name = vaultNameFor(identityId);
    const at = nowIso(now());
    await store.transaction(async (tx) => {
      await vault.put(tx, { owner: VAULT_OWNER, name, plaintext: secretBase32 });
      if (existing === null) {
        await tx.run(
          `INSERT INTO mfa_factors
            (id, identity_id, kind, vault_name, status, last_step, failed_count, locked_until, created_at, confirmed_at)
           VALUES (?, ?, 'totp', ?, 'pending', -1, 0, NULL, ?, NULL)`,
          [makeId(), identityId, name, at],
        );
      } else {
        await tx.run(
          `UPDATE mfa_factors SET status = 'pending', last_step = -1, failed_count = 0, locked_until = NULL,
            confirmed_at = NULL, created_at = ? WHERE identity_id = ? AND kind = 'totp'`,
          [at, identityId],
        );
      }
      await audit.record(tx, {
        actor: { type: 'staff', id: identityId },
        action: 'auth.mfa_begin',
        target: `identity:${identityId}`,
        details: {},
      });
    });
    const issuerName = await resolveIssuer();
    return {
      secret: secretBase32,
      otpauth_uri: buildOtpauthUri({
        issuer: issuerName,
        account: identity.email,
        secretBase32,
      }),
      account: identity.email,
    };
  }

  async function replaceRecoveryCodes(tx, identityId) {
    await tx.run('DELETE FROM mfa_recovery_codes WHERE identity_id = ?', [identityId]);
    const codes = generateRecoveryCodes(10);
    const at = nowIso(now());
    for (const code of codes) {
      await tx.run(
        'INSERT INTO mfa_recovery_codes (id, identity_id, code_hash, created_at, used_at) VALUES (?, ?, ?, ?, NULL)',
        [makeId(), identityId, hashRecoveryCode(code), at],
      );
    }
    return codes;
  }

  async function confirm(identityId, code, { sessionId = null } = {}) {
    const factor = await factorRow(store, identityId);
    if (factor === null || factor.status !== 'pending') {
      throw new AuthError('auth_bad_input', 'Start two-step enrollment before confirming.');
    }
    const secretText = await loadSecret(store, identityId);
    if (secretText === null) throw new AuthError('auth_bad_input', 'Start two-step enrollment before confirming.');
    const key = decodeBase32(secretText);
    const matched = verifyTotp(key, code, now().getTime(), { window: 1, lastStep: Number(factor.last_step) });
    if (matched === null) throw invalid();
    let recoveryCodes;
    let sessionUpgraded = false;
    await store.transaction(async (tx) => {
      const updated = await tx.run(
        `UPDATE mfa_factors SET status = 'active', last_step = ?, confirmed_at = ?, failed_count = 0, locked_until = NULL
         WHERE identity_id = ? AND kind = 'totp' AND status = 'pending' AND last_step < ?`,
        [matched, nowIso(now()), identityId, matched],
      );
      if (updated.changes !== 1) throw invalid();
      recoveryCodes = await replaceRecoveryCodes(tx, identityId);
      if (typeof sessionId === 'string' && sessionId !== '') {
        const scopeRow = await tx.get('SELECT scope FROM sessions WHERE id = ?', [sessionId]);
        if (scopeRow?.scope === 'enroll') {
          await tx.run(`UPDATE sessions SET scope = 'full' WHERE id = ? AND scope = 'enroll'`, [sessionId]);
          sessionUpgraded = true;
        }
      }
      await audit.record(tx, {
        actor: { type: 'staff', id: identityId },
        action: 'auth.mfa_confirm',
        target: `identity:${identityId}`,
        details: { session_upgraded: sessionUpgraded },
      });
    });
    return { recovery_codes: recoveryCodes, session_upgraded: sessionUpgraded };
  }

  async function status(identityId) {
    const factor = await factorRow(store, identityId);
    const enrolled = factor?.status === 'active';
    const pending = factor?.status === 'pending';
    const required = await requiredFor(identityId);
    const left = enrolled
      ? Number(
          (
            await store.get('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE identity_id = ? AND used_at IS NULL', [
              identityId,
            ])
          )?.n ?? 0,
        )
      : 0;
    return {
      enrolled,
      pending,
      required,
      recovery_codes_left: left,
      state: enrolled ? 'on' : required ? 'required_not_set_up' : 'off',
    };
  }

  async function requiredFor(identityId, reader = store) {
    const row = await reader.get(
      `SELECT 1 AS ok
         FROM assignments asg
         JOIN roles r ON r.id = asg.role_id
        WHERE asg.actor_id = ? AND r.require_mfa = 1
        LIMIT 1`,
      [identityId],
    );
    return row !== null;
  }

  async function createChallenge(tx, identityId) {
    const token = randomToken(32);
    const expiresAt = new Date(now().getTime() + CHALLENGE_LIFE_MS);
    await tx.run(
      `INSERT INTO mfa_challenges (id, identity_id, token_hash, created_at, expires_at, attempts, consumed_at)
       VALUES (?, ?, ?, ?, ?, 0, NULL)`,
      [makeId(), identityId, hashToken(token), nowIso(now()), nowIso(expiresAt)],
    );
    return { challenge: token, expiresAt };
  }

  async function consumeChallenge(token) {
    if (typeof token !== 'string' || token === '') return null;
    const row = await store.get(
      `SELECT id, identity_id, expires_at, attempts, consumed_at FROM mfa_challenges WHERE token_hash = ?`,
      [hashToken(token)],
    );
    if (row === null || row.consumed_at !== null) return null;
    if (Date.parse(row.expires_at) <= now().getTime()) return null;
    if (Number(row.attempts) >= CHALLENGE_MAX_ATTEMPTS) return null;
    return {
      id: row.id,
      identityId: row.identity_id,
      attempts: Number(row.attempts),
      expiresAt: new Date(row.expires_at),
    };
  }

  async function markChallengeConsumed(tx, challengeId) {
    await tx.run(`UPDATE mfa_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL`, [
      nowIso(now()),
      challengeId,
    ]);
  }

  async function bumpChallengeAttempt(challengeId) {
    await store.run(`UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = ?`, [challengeId]);
    const row = await store.get(`SELECT attempts FROM mfa_challenges WHERE id = ?`, [challengeId]);
    if (row !== null && Number(row.attempts) >= CHALLENGE_MAX_ATTEMPTS) {
      await store.run(`UPDATE mfa_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL`, [
        nowIso(now()),
        challengeId,
      ]);
    }
  }

  async function assertNotLocked(factor) {
    if (factor?.locked_until !== null && factor?.locked_until !== undefined) {
      const until = Date.parse(factor.locked_until);
      if (until > now().getTime()) {
        throw new AuthError('auth_rate_limited', 'Too many attempts. Try again later.', {
          retryAfterSeconds: Math.max(1, Math.ceil((until - now().getTime()) / 1000)),
        });
      }
    }
  }

  async function registerFailure(identityId) {
    await store.transaction(async (tx) => {
      const factor = await tx.get(
        `SELECT failed_count, locked_until FROM mfa_factors WHERE identity_id = ? AND kind = 'totp'`,
        [identityId],
      );
      if (factor === null) return;
      if (factor.locked_until !== null && Date.parse(factor.locked_until) > now().getTime()) return;
      let failed = Number(factor.failed_count) + 1;
      let lockedUntil = null;
      if (failed >= ACCOUNT_FAIL_THRESHOLD) {
        failed = 0;
        lockedUntil = nowIso(new Date(now().getTime() + ACCOUNT_LOCK_MS));
      }
      await tx.run(
        `UPDATE mfa_factors SET failed_count = ?, locked_until = ? WHERE identity_id = ? AND kind = 'totp'`,
        [failed, lockedUntil, identityId],
      );
    });
  }

  async function clearFailures(tx, identityId) {
    await tx.run(
      `UPDATE mfa_factors SET failed_count = 0, locked_until = NULL WHERE identity_id = ? AND kind = 'totp'`,
      [identityId],
    );
  }

  async function verifyTotpCode(identityId, code) {
    const factor = await factorRow(store, identityId);
    if (factor === null || factor.status !== 'active') return { ok: false };
    await assertNotLocked(factor);
    const secretText = await loadSecret(store, identityId);
    if (secretText === null) return { ok: false };
    const key = decodeBase32(secretText);
    const matched = verifyTotp(key, code, now().getTime(), { window: 1, lastStep: Number(factor.last_step) });
    if (matched === null) return { ok: false };
    return { ok: true, step: matched, factor };
  }

  async function acceptTotp(tx, identityId, step) {
    const updated = await tx.run(
      `UPDATE mfa_factors SET last_step = ? WHERE identity_id = ? AND kind = 'totp' AND status = 'active' AND last_step < ?`,
      [step, identityId, step],
    );
    return updated.changes === 1;
  }

  async function verifyRecoveryCode(identityId, recoveryCode) {
    const factor = await factorRow(store, identityId);
    if (factor === null || factor.status !== 'active') return { ok: false };
    await assertNotLocked(factor);
    const normalized = normalizeRecoveryCode(recoveryCode);
    if (!/^[a-z0-9]{5}-[a-z0-9]{5}$/.test(normalized)) return { ok: false };
    const hash = hashRecoveryCode(normalized);
    const row = await store.get(
      `SELECT id FROM mfa_recovery_codes WHERE identity_id = ? AND code_hash = ? AND used_at IS NULL`,
      [identityId, hash],
    );
    if (row === null) return { ok: false };
    return { ok: true, codeId: row.id, factor };
  }

  async function acceptRecovery(tx, identityId, codeId) {
    const updated = await tx.run(
      `UPDATE mfa_recovery_codes SET used_at = ? WHERE id = ? AND identity_id = ? AND used_at IS NULL`,
      [nowIso(now()), codeId, identityId],
    );
    return updated.changes === 1;
  }

  async function regenerate(identityId, code) {
    const totp = await verifyTotpCode(identityId, code).catch((error) => {
      throw error;
    });
    let recovery = { ok: false };
    if (!totp.ok) {
      recovery = await verifyRecoveryCode(identityId, code);
      if (!recovery.ok) {
        await registerFailure(identityId);
        throw invalid();
      }
    }
    let codes;
    await store.transaction(async (tx) => {
      if (totp.ok) {
        if (!(await acceptTotp(tx, identityId, totp.step))) throw invalid();
      } else if (!(await acceptRecovery(tx, identityId, recovery.codeId))) {
        throw invalid();
      }
      await clearFailures(tx, identityId);
      codes = await replaceRecoveryCodes(tx, identityId);
      await audit.record(tx, {
        actor: { type: 'staff', id: identityId },
        action: 'auth.mfa_recovery_regenerated',
        target: `identity:${identityId}`,
        details: {},
      });
    });
    return { recovery_codes: codes };
  }

  async function disable(identityId, code) {
    if (await requiredFor(identityId)) {
      throw new AuthError('auth_guard', 'Two-step verification is required by a role.');
    }
    const check = await verifyTotpCode(identityId, code);
    if (!check.ok) {
      await registerFailure(identityId);
      throw invalid();
    }
    await store.transaction(async (tx) => {
      if (!(await acceptTotp(tx, identityId, check.step))) throw invalid();
      await vault.remove(tx, { owner: VAULT_OWNER, name: vaultNameFor(identityId) });
      await tx.run(`DELETE FROM mfa_recovery_codes WHERE identity_id = ?`, [identityId]);
      await tx.run(`DELETE FROM mfa_challenges WHERE identity_id = ?`, [identityId]);
      await tx.run(`DELETE FROM mfa_factors WHERE identity_id = ? AND kind = 'totp'`, [identityId]);
      await audit.record(tx, {
        actor: { type: 'staff', id: identityId },
        action: 'auth.mfa_disabled',
        target: `identity:${identityId}`,
        details: {},
      });
    });
  }

  async function setRoleRequirement(tx, roleId, required, { actor, requestId } = {}) {
    const role = await tx.get(`SELECT id, name FROM roles WHERE id = ?`, [roleId]);
    if (role === null) throw new AuthError('auth_not_found', 'Role not found.');
    await tx.run(`UPDATE roles SET require_mfa = ?, updated_at = ? WHERE id = ?`, [
      required ? 1 : 0,
      nowIso(now()),
      roleId,
    ]);
    await audit.record(tx, {
      actor: actor ?? { type: 'system' },
      action: 'auth.mfa_role_requirement',
      target: `role:${roleId}`,
      details: { required: required === true },
      requestId,
    });
    return { id: roleId, require_mfa: required === true };
  }

  async function hasActiveFactor(identityId, reader = store) {
    const factor = await factorRow(reader, identityId);
    return factor?.status === 'active';
  }

  return Object.freeze({
    begin,
    confirm,
    status,
    requiredFor,
    hasActiveFactor,
    createChallenge,
    consumeChallenge,
    markChallengeConsumed,
    bumpChallengeAttempt,
    registerFailure,
    clearFailures,
    verifyTotpCode,
    acceptTotp,
    verifyRecoveryCode,
    acceptRecovery,
    regenerate,
    disable,
    setRoleRequirement,
    assertNotLocked,
  });
}
