// Sessions: 32 random bytes shown once, stored only as a tagged hash. Absolute and idle life, and the identity epoch, end a session.
import { hashToken, randomToken } from '../crypto/tokens.mjs';
import { newId, nowIso } from '../store/normalize.mjs';

export const SESSION_DEFAULTS = Object.freeze({ absoluteMs: 14 * 86_400_000, idleMs: 86_400_000, touchMs: 60_000 });
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const KEEP_REVOKED_MS = 7 * 86_400_000;

export async function revokeAllForIdentity(tx, identityId, nowText) {
  const done = await tx.run('UPDATE sessions SET revoked_at = ? WHERE identity_id = ? AND revoked_at IS NULL', [
    nowText,
    identityId,
  ]);
  return done.changes;
}

const RESOLVE = `SELECT s.id, s.identity_id, s.auth_epoch AS session_epoch, s.last_seen_at, s.expires_at, s.revoked_at, s.scope,
  i.email, i.display_name, i.actor_type, i.email_verified, i.status, i.auth_epoch
  FROM sessions s JOIN identities i ON i.id = s.identity_id WHERE s.token_hash = ?`;

export function createSessions({
  store,
  clock = () => new Date(),
  absoluteMs = SESSION_DEFAULTS.absoluteMs,
  idleMs = SESSION_DEFAULTS.idleMs,
  touchMs = SESSION_DEFAULTS.touchMs,
  keepMs = null,
}) {
  async function create(tx, { identityId, authEpoch, ip, userAgent, scope = 'full' }) {
    const now = clock();
    const token = randomToken(32);
    const id = newId();
    const expiresAt = new Date(now.getTime() + absoluteMs);
    const sessionScope = scope === 'enroll' ? 'enroll' : 'full';
    await tx.run(
      'INSERT INTO sessions (id, identity_id, token_hash, auth_epoch, created_at, last_seen_at, expires_at, revoked_at, ip, user_agent, scope) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        identityId,
        hashToken(token),
        authEpoch,
        nowIso(now),
        nowIso(now),
        nowIso(expiresAt),
        null,
        ip ?? null,
        userAgent ? String(userAgent).slice(0, 200) : null,
        sessionScope,
      ],
    );
    return { id, token, expiresAt, maxAgeSeconds: Math.floor(absoluteMs / 1000), scope: sessionScope };
  }

  async function resolve(token) {
    if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) return null;
    const row = await store.get(RESOLVE, [hashToken(token)]);
    if (row === null) return null;
    const now = clock().getTime();
    const dead =
      row.revoked_at !== null ||
      row.status !== 'active' ||
      Date.parse(row.expires_at) <= now ||
      Date.parse(row.last_seen_at) + idleMs <= now ||
      Number(row.session_epoch) !== Number(row.auth_epoch);
    if (dead) return null;
    if (now - Date.parse(row.last_seen_at) >= touchMs)
      await store.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', [nowIso(new Date(now)), row.id]);
    return {
      session: {
        id: row.id,
        identityId: row.identity_id,
        expiresAt: new Date(row.expires_at),
        scope: row.scope === 'enroll' ? 'enroll' : 'full',
      },
      identity: {
        id: row.identity_id,
        email: row.email,
        displayName: row.display_name,
        actorType: row.actor_type,
        emailVerified: row.email_verified === 1,
        authEpoch: Number(row.auth_epoch),
      },
    };
  }

  const revoke = async (tx, sessionId) =>
    (
      await tx.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [
        nowIso(clock()),
        sessionId,
      ])
    ).changes > 0;
  const revokeAll = (tx, identityId) => revokeAllForIdentity(tx, identityId, nowIso(clock()));

  // A live session: not revoked, inside its absolute life, inside the idle limit, and still on the identity's epoch.
  const LIVE = `FROM sessions s JOIN identities i ON i.id = s.identity_id
    WHERE s.identity_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND s.last_seen_at > ?
      AND s.auth_epoch = i.auth_epoch`;
  const liveParams = (identityId) => {
    const now = clock().getTime();
    return [identityId, nowIso(new Date(now)), nowIso(new Date(now - idleMs))];
  };

  // Rows carry the stored address and user agent. The route turns them into address and device; nothing here selects
  // token_hash.
  const listForIdentity = (reader, identityId) =>
    reader.all(
      `SELECT s.id, s.created_at, s.last_seen_at, s.expires_at, s.ip, s.user_agent ${LIVE}
       ORDER BY s.created_at DESC, s.id DESC LIMIT 100`,
      liveParams(identityId),
    );

  // One session of this identity. A session id of another identity changes nothing and answers false.
  const revokeOwn = async (tx, { identityId, sessionId }) =>
    (
      await tx.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND identity_id = ? AND revoked_at IS NULL', [
        nowIso(clock()),
        sessionId,
        identityId,
      ])
    ).changes > 0;

  const revokeOthers = async (tx, { identityId, keepSessionId }) =>
    (
      await tx.run('UPDATE sessions SET revoked_at = ? WHERE identity_id = ? AND id <> ? AND revoked_at IS NULL', [
        nowIso(clock()),
        identityId,
        keepSessionId,
      ])
    ).changes;

  // keepMs holds a dead session (expired, idle or revoked) for that long before it is deleted. Without it a session
  // goes at expiry or idle limit, and a revoked one after a week.
  async function purgeExpired() {
    const now = clock().getTime();
    const kept = keepMs ?? 0;
    const revokedKept = keepMs ?? KEEP_REVOKED_MS;
    const done = await store.run(
      'DELETE FROM sessions WHERE expires_at <= ? OR last_seen_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?)',
      [nowIso(new Date(now - kept)), nowIso(new Date(now - idleMs - kept)), nowIso(new Date(now - revokedKept))],
    );
    return done.changes;
  }

  return { create, resolve, revoke, revokeAll, purgeExpired, listForIdentity, revokeOwn, revokeOthers };
}
