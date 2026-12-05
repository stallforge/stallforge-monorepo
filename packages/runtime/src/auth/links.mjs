// One-time links for password reset and email verification. Only the token's hash is stored in auth_tokens; the message that
// carries the token goes to the outbox until a notification plugin delivers it. A token works once and then expires.
import { hashToken, randomToken } from '../crypto/tokens.mjs';
import { newId, nowIso } from '../store/normalize.mjs';
import { AuthError } from './errors.mjs';

const DEFAULT_TTL = Object.freeze({ password_reset: 3_600_000, email_verify: 86_400_000 });
const PER_HOUR = 3;
const HOUR = 3_600_000;
const bad = () => new AuthError('auth_token_invalid', 'The link is not valid or has expired.');

export function createLinks({
  store,
  audit,
  identities,
  outbox,
  resetLimiter,
  clock = () => new Date(),
  linkBases = {},
  ttl = DEFAULT_TTL,
}) {
  const guardIp = (kind, ip) => {
    const attemptWindow = resetLimiter?.hit(`${kind}:${ip ?? 'unknown'}`);
    if (attemptWindow !== undefined && !attemptWindow.allowed)
      throw new AuthError('auth_rate_limited', 'Too many requests. Try again later.', {
        retryAfterSeconds: attemptWindow.retryAfterSeconds,
      });
  };

  // Older unused tokens of the same purpose die when a new one is issued; at most three are issued per identity and hour.
  async function issue(tx, identity, purpose, requestId) {
    const now = clock();
    const nowText = nowIso(now);
    const recent = await tx.get(
      'SELECT COUNT(*) AS n FROM auth_tokens WHERE identity_id = ? AND purpose = ? AND created_at > ?',
      [identity.id, purpose, nowIso(new Date(now.getTime() - HOUR))],
    );
    if (Number(recent.n) >= PER_HOUR) return false;
    await tx.run('UPDATE auth_tokens SET used_at = ? WHERE identity_id = ? AND purpose = ? AND used_at IS NULL', [
      nowText,
      identity.id,
      purpose,
    ]);
    const token = randomToken(32);
    const expiresAt = nowIso(new Date(now.getTime() + ttl[purpose]));
    await tx.run(
      'INSERT INTO auth_tokens (id, identity_id, purpose, token_hash, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [newId(), identity.id, purpose, hashToken(token), nowText, expiresAt, null],
    );
    const base = linkBases[purpose];
    const payload = { token, expires_at: expiresAt };
    if (base) payload.url = `${base}${base.includes('?') ? '&' : '?'}token=${token}`;
    await outbox.enqueue(tx, { kind: purpose, recipient: identity.email, payload, ttlMs: ttl[purpose] });
    await audit.record(tx, {
      actor: { type: identity.actorType, id: identity.id },
      action: `auth.${purpose}_request`,
      target: `identity:${identity.id}`,
      details: {},
      requestId,
    });
    return true;
  }

  async function consume(tx, token, purpose) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw bad();
    const row = await tx.get(
      'SELECT id, identity_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ? AND purpose = ?',
      [hashToken(token), purpose],
    );
    if (row === null || row.used_at !== null || Date.parse(row.expires_at) <= clock().getTime()) throw bad();
    const used = await tx.run('UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL', [
      nowIso(clock()),
      row.id,
    ]);
    if (used.changes !== 1) throw bad();
    return row.identity_id;
  }

  // A consumed token must not stay readable in a pending outbox payload.
  async function scrubPending(tx, kind, recipient) {
    const rows = await tx.all(
      "SELECT id FROM outbox_messages WHERE status = 'pending' AND kind = ? AND recipient = ?",
      [kind, recipient],
    );
    for (const row of rows) await outbox.markSent(tx, row.id);
  }

  // The answer is the same for every email; an unknown email still performs one audited write so timing does not differ much.
  async function requestPasswordReset({ email, ip, requestId }) {
    guardIp('reset', ip);
    const identity = await identities.getByEmail(store, email);
    if (identity === null || identity.status !== 'active') {
      await audit.recordNow({
        actor: { type: 'anonymous' },
        action: 'auth.password_reset_request',
        outcome: 'failure',
        details: { reason: 'unknown_identity', ip },
        requestId,
      });
      return;
    }
    await store.transaction((tx) => issue(tx, identity, 'password_reset', requestId));
  }

  async function completePasswordReset({ token, password, ip, requestId }) {
    guardIp('link', ip);
    const credential = await identities.prepareCredential(password);
    return store.transaction(async (tx) => {
      const identityId = await consume(tx, token, 'password_reset');
      const identity = await identities.getById(tx, identityId);
      if (identity === null || identity.status !== 'active') throw bad();
      const actor = { type: identity.actorType, id: identityId };
      await identities.setPassword(tx, { identityId, credential, actor, requestId, reason: 'reset' });
      await identities.markEmailVerified(tx, { identityId, actor, requestId });
      await scrubPending(tx, 'password_reset', identity.email);
      return { identityId };
    });
  }

  async function requestEmailVerification({ identityId, requestId }) {
    const identity = await identities.getById(store, identityId);
    if (identity === null || identity.status !== 'active' || identity.emailVerified) return;
    await store.transaction((tx) => issue(tx, identity, 'email_verify', requestId));
  }

  async function confirmEmail({ token, ip, requestId }) {
    guardIp('link', ip);
    return store.transaction(async (tx) => {
      const identityId = await consume(tx, token, 'email_verify');
      const identity = await identities.getById(tx, identityId);
      if (identity === null) throw bad();
      await identities.markEmailVerified(tx, {
        identityId,
        actor: { type: identity.actorType, id: identityId },
        requestId,
      });
      await scrubPending(tx, 'email_verify', identity.email);
      return { identityId };
    });
  }

  async function purge() {
    const cutoff = nowIso(new Date(clock().getTime() - 7 * 86_400_000));
    return (await store.run('DELETE FROM auth_tokens WHERE expires_at <= ?', [cutoff])).changes;
  }

  return { requestPasswordReset, completePasswordReset, requestEmailVerification, confirmEmail, purge };
}
