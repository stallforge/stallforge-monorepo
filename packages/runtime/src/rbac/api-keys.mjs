// API keys: `<id>.<secret>`, shown once. Only the secret's tagged hash is stored. A key acts as an api-key actor with its own
// role assignments; its own scope narrows them. Revocation and expiry are checked on every use, never from the cache.
import { hashToken, randomToken, tokenMatches } from '../crypto/tokens.mjs';
import { newId, nowIso } from '../store/normalize.mjs';
import { RbacError } from './errors.mjs';

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]{8,512})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCOPE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DUMMY = hashToken('a placeholder so a missing key costs the same comparison');
const who = (actor) => (actor ? { type: actor.type, id: actor.id } : { type: 'system' });

export function createApiKeys({ store, audit, actors, buffer, clock = () => new Date() }) {
  async function create(tx, { name, tenantId = null, storeId = null, expiresAt = null, actor, requestId }) {
    if (typeof name !== 'string' || name.trim() === '' || name.length > 200)
      throw new RbacError('rbac_invalid', 'the key name has 1 to 200 characters');
    for (const part of [tenantId, storeId])
      if (part !== null && (typeof part !== 'string' || !SCOPE_ID.test(part)))
        throw new RbacError('rbac_invalid', 'scope ids are 1 to 64 letters, digits, hyphens or underscores');
    if (expiresAt !== null && !(expiresAt instanceof Date && expiresAt.getTime() > clock().getTime()))
      throw new RbacError('rbac_invalid', 'the expiry must be a date in the future');
    const id = newId();
    const secret = randomToken(32);
    const prefix = id.slice(-8);
    await actors.create(tx, { type: 'api-key', id, displayName: name, actor, requestId });
    await tx.run(
      'INSERT INTO api_keys (id, name, key_prefix, secret_hash, tenant_id, store_id, expires_at, revoked_at, last_used_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        name.trim(),
        prefix,
        hashToken(secret),
        tenantId,
        storeId,
        expiresAt === null ? null : nowIso(expiresAt),
        null,
        null,
        nowIso(clock()),
        actor?.id ?? null,
      ],
    );
    await audit.record(tx, {
      actor: who(actor),
      action: 'apikey.create',
      target: `apikey:${id}`,
      details: {
        name,
        prefix,
        tenant_id: tenantId,
        store_id: storeId,
        expires_at: expiresAt === null ? null : nowIso(expiresAt),
      },
      requestId,
    });
    return { id, token: `${id}.${secret}`, prefix, expiresAt };
  }

  async function rotate(tx, { id, actor, requestId }) {
    const row = await tx.get('SELECT revoked_at, key_prefix FROM api_keys WHERE id = ?', [id]);
    if (row === null) throw new RbacError('rbac_not_found', 'No such API key.');
    if (row.revoked_at !== null) throw new RbacError('rbac_invalid', 'A revoked key cannot be rotated.');
    const secret = randomToken(32);
    await tx.run('UPDATE api_keys SET secret_hash = ? WHERE id = ?', [hashToken(secret), id]);
    await audit.record(tx, {
      actor: who(actor),
      action: 'apikey.rotate',
      target: `apikey:${id}`,
      details: { prefix: row.key_prefix },
      requestId,
    });
    return { id, token: `${id}.${secret}`, prefix: row.key_prefix };
  }

  async function revoke(tx, { id, actor, requestId }) {
    const row = await tx.get('SELECT revoked_at FROM api_keys WHERE id = ?', [id]);
    if (row === null) throw new RbacError('rbac_not_found', 'No such API key.');
    if (row.revoked_at !== null) return false;
    await tx.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', [nowIso(clock()), id]);
    await audit.record(tx, {
      actor: who(actor),
      action: 'apikey.revoke',
      target: `apikey:${id}`,
      details: {},
      requestId,
    });
    return true;
  }

  const list = async (reader, { limit = 100 } = {}) =>
    (
      await reader.all(
        'SELECT id, name, key_prefix, tenant_id, store_id, expires_at, revoked_at, last_used_at, created_at FROM api_keys ORDER BY created_at, id LIMIT ?',
        [Math.min(Math.max(Number(limit) || 100, 1), 500)],
      )
    ).map((row) => ({
      id: row.id,
      name: row.name,
      prefix: row.key_prefix,
      tenantId: row.tenant_id,
      storeId: row.store_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      lastUsedAt: row.last_used_at,
      createdAt: row.created_at,
    }));

  // Layer authenticator. A bearer value without a dot is a session token and belongs to the session authenticator.
  async function authenticate({ headers }) {
    const match = BEARER.exec(headers.authorization ?? '');
    if (match === null || !match[1].includes('.')) return null;
    const parts = match[1].split('.');
    if (parts.length !== 2 || !UUID.test(parts[0]) || parts[1] === '') return null;
    const row = await store.get(
      'SELECT k.secret_hash, k.tenant_id, k.store_id, k.expires_at, k.revoked_at, a.status FROM api_keys k JOIN actors a ON a.id = k.id WHERE k.id = ?',
      [parts[0]],
    );
    const matches = tokenMatches(parts[1], row === null ? DUMMY : row.secret_hash);
    const now = clock();
    if (row === null || !matches || row.revoked_at !== null || row.status !== 'active') return null;
    if (row.expires_at !== null && Date.parse(row.expires_at) <= now.getTime()) return null;
    buffer.add('api-key.last-used', parts[0], nowIso(now));
    return {
      id: parts[0],
      type: 'api-key',
      scope: { tenant_id: row.tenant_id ?? undefined, store_id: row.store_id ?? undefined },
    };
  }

  return { create, rotate, revoke, list, authenticate };
}
