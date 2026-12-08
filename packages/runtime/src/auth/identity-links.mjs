// Explicit links from a local identity to a login-provider subject.
import { newId, nowIso } from '../store/normalize.mjs';
import { PLATFORM_SCOPE } from '../tenancy/scope.mjs';
import { AuthError } from './errors.mjs';

const toLink = (row) =>
  row === null
    ? null
    : Object.freeze({
        id: row.id,
        tenantId: row.tenant_id,
        storeId: row.store_id,
        identityId: row.identity_id,
        provider: row.provider,
        subject: row.subject,
        emailAtLink: row.email_at_link,
        linkedBy: row.linked_by,
        createdAt: row.created_at,
      });

export function createIdentityLinks({ clock = () => new Date(), scope = PLATFORM_SCOPE } = {}) {
  const tenantId = scope.tenant;
  const storeId = scope.store;

  async function find(reader, { provider, subject }) {
    if (typeof provider !== 'string' || provider === '' || typeof subject !== 'string' || subject === '') return null;
    return toLink(
      await reader.get(
        `SELECT id, tenant_id, store_id, identity_id, provider, subject, email_at_link, linked_by, created_at
         FROM identity_links WHERE tenant_id = ? AND store_id = ? AND provider = ? AND subject = ?`,
        [tenantId, storeId, provider, subject],
      ),
    );
  }

  async function getById(reader, id) {
    if (typeof id !== 'string' || id === '') return null;
    return toLink(
      await reader.get(
        `SELECT id, tenant_id, store_id, identity_id, provider, subject, email_at_link, linked_by, created_at
         FROM identity_links WHERE id = ?`,
        [id],
      ),
    );
  }

  async function listFor(reader, { identityId } = {}) {
    if (identityId !== undefined) {
      return (
        await reader.all(
          `SELECT id, tenant_id, store_id, identity_id, provider, subject, email_at_link, linked_by, created_at
           FROM identity_links WHERE tenant_id = ? AND store_id = ? AND identity_id = ? ORDER BY created_at, id`,
          [tenantId, storeId, identityId],
        )
      ).map(toLink);
    }
    return (
      await reader.all(
        `SELECT id, tenant_id, store_id, identity_id, provider, subject, email_at_link, linked_by, created_at
         FROM identity_links WHERE tenant_id = ? AND store_id = ? ORDER BY created_at, id`,
        [tenantId, storeId],
      )
    ).map(toLink);
  }

  async function link(
    tx,
    { identityId, provider, subject, emailAtLink = null, linkedBy, actor, requestId, audit = null },
  ) {
    if (typeof identityId !== 'string' || identityId === '')
      throw new AuthError('auth_bad_input', 'An identity id is required to create a link.');
    if (typeof provider !== 'string' || provider === '' || provider.length > 200)
      throw new AuthError('auth_bad_input', 'A provider name is required.');
    if (typeof subject !== 'string' || subject === '' || subject.length > 500)
      throw new AuthError('auth_bad_input', 'A provider subject is required.');
    if (typeof linkedBy !== 'string' || linkedBy === '')
      throw new AuthError('auth_bad_input', 'linked_by is required.');
    const identity = await tx.get('SELECT id FROM identities WHERE id = ?', [identityId]);
    if (identity === null) throw new AuthError('auth_not_found', 'The identity does not exist.');
    const existing = await find(tx, { provider, subject });
    if (existing !== null) {
      throw new AuthError('auth_identity_exists', 'That provider subject is already linked.', {
        reason: 'duplicate_link',
        linkId: existing.id,
      });
    }
    const id = newId();
    const now = nowIso(clock());
    await tx.run(
      `INSERT INTO identity_links
        (id, tenant_id, store_id, identity_id, provider, subject, email_at_link, linked_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, tenantId, storeId, identityId, provider, subject, emailAtLink, linkedBy, now],
    );
    if (audit !== null) {
      await audit.record(tx, {
        actor: actor ?? { type: 'system' },
        action: 'auth.identity_link.created',
        target: `identity_link:${id}`,
        details: { identity_id: identityId, provider, subject, linked_by: linkedBy },
        requestId,
      });
    }
    return toLink(
      await tx.get(
        `SELECT id, tenant_id, store_id, identity_id, provider, subject, email_at_link, linked_by, created_at
       FROM identity_links WHERE id = ?`,
        [id],
      ),
    );
  }

  async function unlink(tx, { id, actor, requestId, audit = null }) {
    const row = await getById(tx, id);
    if (row === null) return false;
    if (row.tenantId !== tenantId || row.storeId !== storeId) {
      throw new AuthError('auth_not_found', 'The link does not exist in this scope.');
    }
    await tx.run('DELETE FROM identity_links WHERE id = ?', [id]);
    if (audit !== null) {
      await audit.record(tx, {
        actor: actor ?? { type: 'system' },
        action: 'auth.identity_link.removed',
        target: `identity_link:${id}`,
        details: { identity_id: row.identityId, provider: row.provider, subject: row.subject },
        requestId,
      });
    }
    return true;
  }

  async function countLinked(reader) {
    const row = await reader.get(
      `SELECT COUNT(DISTINCT identity_id) AS n FROM identity_links WHERE tenant_id = ? AND store_id = ?`,
      [tenantId, storeId],
    );
    return Number(row?.n ?? 0);
  }

  return Object.freeze({ find, getById, listFor, link, unlink, countLinked, scope: { tenantId, storeId } });
}
