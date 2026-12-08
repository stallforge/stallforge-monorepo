// Sign-in. An attempt is charged BEFORE the password is checked and refunded by a success, so a burst of parallel guesses
// cannot exceed the lockout threshold. Every identity that cannot be checked still costs one derivation and gets one message.
import { hashPassword, parseHash, verifyPassword } from '../crypto/password.mjs';
import { normalizeEmail, nowIso } from '../store/normalize.mjs';
import { AuthError } from './errors.mjs';

export const LOCKOUT_DEFAULTS = Object.freeze({ threshold: 5, baseMs: 15 * 60_000, maxMs: 24 * 3_600_000 });
export const lockDurationMs = (level, { baseMs, maxMs } = LOCKOUT_DEFAULTS) =>
  Math.min(baseMs * 2 ** (level - 1), maxMs);
const invalid = () => new AuthError('auth_invalid_credentials', 'The email or password is not correct.');

const SELECT = `SELECT i.id, i.email, i.display_name, i.actor_type, i.email_verified, i.status, i.auth_epoch, c.hash
  FROM identities i LEFT JOIN credentials c ON c.identity_id = i.id AND c.kind = 'password'`;

export function createSignIn({
  store,
  audit,
  sessions,
  ipLimiter,
  clock = () => new Date(),
  lockout = {},
  mfa = null,
}) {
  const policy = { ...LOCKOUT_DEFAULTS, ...lockout };
  const byId = (id) => store.get(`${SELECT} WHERE i.id = ?`, [id]);
  const byEmail = (email) =>
    typeof email !== 'string' || email.length > 320
      ? Promise.resolve(null)
      : store.get(`${SELECT} WHERE i.email_normalized = ?`, [normalizeEmail(email.trim())]);

  // Counts this attempt. Locked credentials are not charged further. Reaching the threshold locks for the next attempts.
  const charge = (identityId) =>
    store.transaction(async (tx) => {
      const now = clock();
      const row = await tx.get(
        "SELECT failed_count, lock_level, locked_until FROM credentials WHERE identity_id = ? AND kind = 'password'",
        [identityId],
      );
      if (row === null) return { allowed: false, reason: 'no_credential' };
      if (row.locked_until !== null && Date.parse(row.locked_until) > now.getTime())
        return { allowed: false, reason: 'locked' };
      let failed = Number(row.failed_count) + 1;
      let level = Number(row.lock_level);
      let lockedUntil = null;
      if (failed >= policy.threshold) {
        level += 1;
        failed = 0;
        lockedUntil = nowIso(new Date(now.getTime() + lockDurationMs(level, policy)));
      }
      await tx.run(
        "UPDATE credentials SET failed_count = ?, lock_level = ?, locked_until = ?, updated_at = ? WHERE identity_id = ? AND kind = 'password'",
        [failed, level, lockedUntil, nowIso(now), identityId],
      );
      return { allowed: true, lockedUntil };
    });

  async function verify({ email, identityId, password, ip, requestId, action = 'auth.sign_in' }, onSuccess) {
    const attemptWindow = ipLimiter?.hit(`ip:${ip ?? 'unknown'}`);
    if (attemptWindow !== undefined && !attemptWindow.allowed) {
      if (attemptWindow.first)
        await audit.recordNow({
          actor: { type: 'anonymous' },
          action,
          outcome: 'denied',
          details: { reason: 'ip_rate_limited', ip },
          requestId,
        });
      throw new AuthError('auth_rate_limited', 'Too many attempts. Try again later.', {
        retryAfterSeconds: attemptWindow.retryAfterSeconds,
      });
    }
    const row = identityId === undefined ? await byEmail(email) : await byId(identityId);
    const checkable = row !== null && row.hash !== null && row.status === 'active';
    let decision = {
      allowed: false,
      reason: row === null ? 'unknown_identity' : row.status !== 'active' ? 'disabled' : 'no_credential',
    };
    if (checkable) decision = await charge(row.id);
    // The derivation runs in every case: against the stored hash when the attempt may be checked, against a dummy otherwise.
    const result = await verifyPassword(
      typeof password === 'string' ? password : '',
      decision.allowed ? row.hash : null,
    );
    if (!decision.allowed || !result.ok) {
      const details = { reason: decision.allowed ? 'wrong_password' : decision.reason, ip };
      if (decision.lockedUntil) details.locked_until = decision.lockedUntil;
      await audit.recordNow({
        actor: row === null ? { type: 'anonymous' } : { type: row.actor_type, id: row.id },
        action,
        outcome: 'failure',
        details,
        requestId,
      });
      throw invalid();
    }
    let rehash = null;
    if (result.needsRehash) {
      try {
        rehash = await hashPassword(password);
      } catch (error) {
        if (error?.code !== 'password_policy') throw error;
      }
    }
    return store.transaction(async (tx) => {
      const now = nowIso(clock());
      await tx.run(
        "UPDATE credentials SET failed_count = 0, lock_level = 0, locked_until = NULL, updated_at = ? WHERE identity_id = ? AND kind = 'password'",
        [now, row.id],
      );
      if (rehash !== null) {
        await tx.run(
          "UPDATE credentials SET hash = ?, algorithm = ?, updated_at = ? WHERE identity_id = ? AND kind = 'password' AND hash = ?",
          [rehash, parseHash(rehash).algorithm, now, row.id, row.hash],
        );
      }
      const fresh = await tx.get('SELECT status, auth_epoch FROM identities WHERE id = ?', [row.id]);
      if (fresh.status !== 'active') throw invalid();
      const identity = {
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        actorType: row.actor_type,
        emailVerified: row.email_verified === 1,
        authEpoch: Number(fresh.auth_epoch),
      };
      const value = await onSuccess(tx, identity, { rehashed: rehash !== null });
      return { identity, value };
    });
  }

  async function signIn({ email, password, ip, userAgent, requestId }) {
    const { identity, value } = await verify({ email, password, ip, requestId }, async (tx, who, { rehashed }) => {
      if (mfa !== null && (await mfa.hasActiveFactor(who.id, tx))) {
        const challenge = await mfa.createChallenge(tx, who.id);
        await audit.record(tx, {
          actor: { type: who.actorType, id: who.id },
          action: 'auth.mfa_challenge',
          target: `identity:${who.id}`,
          outcome: 'success',
          details: { ip, rehashed },
          requestId,
        });
        return { kind: 'mfa', challenge: challenge.challenge, expiresAt: challenge.expiresAt };
      }
      const enrollRequired = mfa !== null && (await mfa.requiredFor(who.id, tx));
      const scope = enrollRequired ? 'enroll' : 'full';
      const created = await sessions.create(tx, {
        identityId: who.id,
        authEpoch: who.authEpoch,
        ip,
        userAgent,
        scope,
      });
      await audit.record(tx, {
        actor: { type: who.actorType, id: who.id },
        action: 'auth.sign_in',
        target: `session:${created.id}`,
        outcome: 'success',
        details: { ip, rehashed, scope, enroll_required: enrollRequired },
        requestId,
      });
      return {
        kind: enrollRequired ? 'enroll' : 'session',
        ...created,
        enrollRequired,
      };
    });
    if (value.kind === 'mfa') {
      return { identity, mfa: { challenge: value.challenge, expiresAt: value.expiresAt } };
    }
    const session = {
      identity,
      token: value.token,
      expiresAt: value.expiresAt,
      maxAgeSeconds: value.maxAgeSeconds,
    };
    if (value.kind === 'enroll') session.mfa = { enroll_required: true };
    return session;
  }

  return { verify, signIn };
}
