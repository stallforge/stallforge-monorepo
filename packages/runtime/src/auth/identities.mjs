// Identity owns who a person is (stable id, email, verified flag). Credentials sit in their own table and carry a tagged hash.
import { hashPassword, parseHash } from '../crypto/password.mjs';
import { newId, normalizeEmail, nowIso } from '../store/normalize.mjs';
import { AuthError } from './errors.mjs';
import { revokeAllForIdentity } from './sessions.mjs';

const ACTOR_TYPES = ['staff', 'partner'];
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const COLUMNS = 'id, email, display_name, actor_type, email_verified, status, auth_epoch, created_at';
const algorithmOf = (hash) => parseHash(hash)?.algorithm ?? null;

// Hash before opening a transaction: a derivation inside a write transaction would hold the database lock.
export async function prepareCredential(password) {
  let hash;
  try {
    hash = await hashPassword(password);
  } catch (error) {
    if (error?.code === 'password_policy') throw new AuthError('auth_password_policy', error.message);
    throw error;
  }
  return { hash, algorithm: algorithmOf(hash) };
}

// An imported hash must be a recognised, bounded argon2id or scrypt string.
export function importCredential(hash) {
  const algorithm = algorithmOf(hash);
  if (algorithm === null)
    throw new AuthError(
      'auth_password_policy',
      'The imported hash is not a recognised argon2id or scrypt string within the accepted bounds.',
    );
  return { hash, algorithm };
}

const toIdentity = (row) =>
  row === null
    ? null
    : Object.freeze({
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        actorType: row.actor_type,
        emailVerified: row.email_verified === 1,
        status: row.status,
        authEpoch: Number(row.auth_epoch),
        createdAt: row.created_at,
      });

export function createIdentities({ audit, clock = () => new Date(), beforeDisable, afterCreate = async () => {} }) {
  if (typeof beforeDisable !== 'function') {
    throw new TypeError(
      'createIdentities needs beforeDisable(tx, identityId): the last-superuser guard of the access-control module',
    );
  }
  const stamp = () => nowIso(clock());
  const who = (actor) => actor ?? { type: 'system' };

  async function create(
    tx,
    { email, displayName, actorType = 'staff', credential, emailVerified = false, actor, requestId },
  ) {
    if (typeof email !== 'string' || !EMAIL.test(email.trim()) || email.trim().length > 320)
      throw new AuthError('auth_bad_input', 'The email address is not valid.');
    if (typeof displayName !== 'string' || displayName.trim().length < 1 || displayName.length > 200)
      throw new AuthError('auth_bad_input', 'The display name must have 1 to 200 characters.');
    if (!ACTOR_TYPES.includes(actorType))
      throw new AuthError('auth_bad_input', `The actor type must be one of ${ACTOR_TYPES.join(', ')}.`);
    if (typeof credential?.hash !== 'string' || algorithmOf(credential.hash) === null)
      throw new AuthError('auth_bad_input', 'A prepared credential is required.');
    const cleaned = email.trim();
    const normalized = normalizeEmail(cleaned);
    if ((await tx.get('SELECT id FROM identities WHERE email_normalized = ?', [normalized])) !== null) {
      throw new AuthError('auth_identity_exists', 'An account with this email already exists.');
    }
    const id = newId();
    const now = stamp();
    await tx.run(
      'INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, cleaned, normalized, emailVerified ? 1 : 0, displayName.trim(), actorType, 'active', 1, now, now],
    );
    await tx.run(
      'INSERT INTO credentials (id, identity_id, kind, hash, algorithm, failed_count, lock_level, locked_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [newId(), id, 'password', credential.hash, credential.algorithm, 0, 0, null, now, now],
    );
    const identity = toIdentity(await tx.get(`SELECT ${COLUMNS} FROM identities WHERE id = ?`, [id]));
    await audit.record(tx, {
      actor: who(actor),
      action: 'identity.create',
      target: `identity:${id}`,
      details: { actor_type: actorType, algorithm: credential.algorithm },
      requestId,
    });
    await afterCreate(tx, identity);
    return identity;
  }

  const getById = async (reader, id) =>
    toIdentity(await reader.get(`SELECT ${COLUMNS} FROM identities WHERE id = ?`, [id]));
  const getByEmail = async (reader, email) =>
    typeof email !== 'string' || email.length > 320
      ? null
      : toIdentity(
          await reader.get(`SELECT ${COLUMNS} FROM identities WHERE email_normalized = ?`, [
            normalizeEmail(email.trim()),
          ]),
        );

  // A changed epoch makes every older session invalid; the sessions are also revoked in the same transaction.
  async function bumpEpoch(tx, identityId, now = stamp()) {
    await tx.run('UPDATE identities SET auth_epoch = auth_epoch + 1, updated_at = ? WHERE id = ?', [now, identityId]);
    await revokeAllForIdentity(tx, identityId, now);
    return Number((await tx.get('SELECT auth_epoch FROM identities WHERE id = ?', [identityId])).auth_epoch);
  }

  async function setPassword(tx, { identityId, credential, actor, requestId, reason = 'password_change' }) {
    const now = stamp();
    const updated = await tx.run(
      "UPDATE credentials SET hash = ?, algorithm = ?, failed_count = 0, lock_level = 0, locked_until = NULL, updated_at = ? WHERE identity_id = ? AND kind = 'password'",
      [credential.hash, credential.algorithm, now, identityId],
    );
    if (updated.changes === 0) {
      await tx.run(
        'INSERT INTO credentials (id, identity_id, kind, hash, algorithm, failed_count, lock_level, locked_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [newId(), identityId, 'password', credential.hash, credential.algorithm, 0, 0, null, now, now],
      );
    }
    const authEpoch = await bumpEpoch(tx, identityId, now);
    await audit.record(tx, {
      actor: who(actor),
      action: 'auth.password_set',
      target: `identity:${identityId}`,
      details: { reason, algorithm: credential.algorithm },
      requestId,
    });
    return { authEpoch };
  }

  async function markEmailVerified(tx, { identityId, actor, requestId }) {
    const done = await tx.run(
      'UPDATE identities SET email_verified = 1, updated_at = ? WHERE id = ? AND email_verified = 0',
      [stamp(), identityId],
    );
    if (done.changes > 0)
      await audit.record(tx, {
        actor: who(actor),
        action: 'identity.verify_email',
        target: `identity:${identityId}`,
        details: {},
        requestId,
      });
    return done.changes > 0;
  }

  async function disable(tx, { identityId, actor, requestId }) {
    await beforeDisable(tx, identityId);
    const now = stamp();
    const done = await tx.run(
      "UPDATE identities SET status = 'disabled', updated_at = ? WHERE id = ? AND status = 'active'",
      [now, identityId],
    );
    if (done.changes === 0) return false;
    await bumpEpoch(tx, identityId, now);
    await audit.record(tx, {
      actor: who(actor),
      action: 'identity.disable',
      target: `identity:${identityId}`,
      details: {},
      requestId,
    });
    return true;
  }

  async function unlock(tx, { identityId, actor, requestId }) {
    await tx.run(
      "UPDATE credentials SET failed_count = 0, lock_level = 0, locked_until = NULL, updated_at = ? WHERE identity_id = ? AND kind = 'password'",
      [stamp(), identityId],
    );
    await audit.record(tx, {
      actor: who(actor),
      action: 'auth.unlock',
      target: `identity:${identityId}`,
      details: {},
      requestId,
    });
  }

  return {
    create,
    getById,
    getByEmail,
    setPassword,
    bumpEpoch,
    markEmailVerified,
    disable,
    unlock,
    prepareCredential,
    importCredential,
  };
}
