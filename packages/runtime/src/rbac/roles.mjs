// Roles: named sets of allow-only policies. The superuser role is seeded, flagged as a system role and never changes.
import { newId, nowIso } from '../store/normalize.mjs';
import { RbacError } from './errors.mjs';
import { platformOnlyIn } from './platform-only.mjs';
import { parsePolicy, policyMatches, SUPERUSER_ROLE } from './policy.mjs';

const NAME = /^[a-z][a-z0-9_-]{1,63}$/;
const invalid = (message) => new RbacError('rbac_invalid', message);
const who = (actor) => (actor ? { type: actor.type, id: actor.id } : { type: 'system' });
/** Permissions needed to keep editing roles; removing the last grant of either is refused for the caller. */
const ROLE_PAGE_ACCESS = Object.freeze(['role:read', 'role:write']);

async function actorWouldLosePageAccess(tx, actor, editedRoleId, nextPolicies) {
  if (!actor?.id || actor.superuser === true || actor.type === 'system') return [];
  const assignments = await tx.all('SELECT role_id FROM assignments WHERE actor_id = ?', [actor.id]);
  if (assignments.length === 0) return [];
  const held = [];
  for (const row of assignments) {
    if (row.role_id === editedRoleId) held.push(...nextPolicies);
    else {
      const policies = await tx.all('SELECT policy FROM role_policies WHERE role_id = ?', [row.role_id]);
      held.push(...policies.map((p) => p.policy));
    }
  }
  return ROLE_PAGE_ACCESS.filter((needed) => !held.some((h) => policyMatches(h, needed)));
}

// A role may name any well-formed policy, registered or not; `*:*` is the superuser role's alone.
function cleanPolicies(list) {
  if (!Array.isArray(list) || list.length > 500) throw invalid('policies must be a list of at most 500 entries');
  const unique = [...new Set(list)];
  for (const policy of unique) {
    if (parsePolicy(policy) === null)
      throw invalid(`"${String(policy).slice(0, 80)}" is not a policy of the form resource:operation or resource:*`);
    if (policy === '*:*') throw invalid('*:* belongs to the superuser role only');
  }
  return unique.sort();
}
function cleanName(name) {
  if (typeof name !== 'string' || !NAME.test(name) || name === SUPERUSER_ROLE) {
    throw invalid('a role name has 2 to 64 lower-case letters, digits, hyphens or underscores and is not reserved');
  }
  return name;
}
const cleanDescription = (text) => {
  if (typeof text !== 'string' || text.length > 500) throw invalid('the description has at most 500 characters');
  return text;
};
const shape = (row, links) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  isSystem: row.is_system === 1,
  requireMfa: Number(row.require_mfa ?? 0) === 1,
  policies: links.map((link) => link.policy),
});

export function createRoles({ audit, bump, clock = () => new Date() }) {
  const stamp = () => nowIso(clock());

  async function get(reader, id) {
    const row = await reader.get('SELECT id, name, description, is_system, require_mfa FROM roles WHERE id = ?', [id]);
    return row === null
      ? null
      : shape(row, await reader.all('SELECT policy FROM role_policies WHERE role_id = ? ORDER BY policy', [id]));
  }
  async function getByName(reader, name) {
    const row = await reader.get('SELECT id FROM roles WHERE name = ?', [name]);
    return row === null ? null : get(reader, row.id);
  }
  async function list(reader) {
    const roles = await reader.all('SELECT id, name, description, is_system, require_mfa FROM roles ORDER BY name');
    const links = await reader.all('SELECT role_id, policy FROM role_policies ORDER BY policy');
    return roles.map((row) =>
      shape(
        row,
        links.filter((link) => link.role_id === row.id),
      ),
    );
  }

  async function create(tx, { name, description = '', policies = [], actor, requestId }) {
    cleanName(name);
    cleanDescription(description);
    const wanted = cleanPolicies(policies);
    if ((await tx.get('SELECT id FROM roles WHERE name = ?', [name])) !== null)
      throw new RbacError('rbac_exists', `A role named "${name}" already exists.`);
    const id = newId();
    const now = stamp();
    await tx.run(
      'INSERT INTO roles (id, name, description, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, name, description, 0, now, now],
    );
    for (const policy of wanted)
      await tx.run('INSERT INTO role_policies (role_id, policy) VALUES (?, ?)', [id, policy]);
    await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'role.create',
      target: `role:${id}`,
      details: { name, policies: wanted },
      requestId,
    });
    return get(tx, id);
  }

  async function update(tx, { id, name, description, policies, actor, requestId }) {
    const role = await get(tx, id);
    if (role === null) throw new RbacError('rbac_not_found', 'No such role.');
    if (role.isSystem) throw new RbacError('rbac_immutable', 'The superuser role cannot be changed.');
    const next = { name: cleanName(name ?? role.name), description: cleanDescription(description ?? role.description) };
    if (next.name !== role.name && (await tx.get('SELECT id FROM roles WHERE name = ?', [next.name])) !== null) {
      throw new RbacError('rbac_exists', `A role named "${next.name}" already exists.`);
    }
    const wanted = policies === undefined ? role.policies : cleanPolicies(policies);
    const added = wanted.filter((policy) => !role.policies.includes(policy));
    const removed = role.policies.filter((policy) => !wanted.includes(policy));
    const addedPlatform = platformOnlyIn(added);
    if (addedPlatform.length > 0) {
      const nonPlatform = await tx.get(
        `SELECT COUNT(*) AS n FROM assignments WHERE role_id = ? AND scope_key != 'platform'`,
        [id],
      );
      if (Number(nonPlatform.n) > 0) {
        const named = addedPlatform.join(', ');
        const denial = {
          actor: who(actor),
          action: 'role.update',
          target: `role:${id}`,
          outcome: 'denied',
          details: { policies: addedPlatform, reason: 'platform_only' },
          requestId,
        };
        setImmediate(() => {
          audit.recordNow(denial).catch(() => {});
        });
        throw new RbacError('rbac_platform_only', `cannot add ${named} while the role has tenant or store assignments`);
      }
    }
    const missingAccess = await actorWouldLosePageAccess(tx, actor, id, wanted);
    if (missingAccess.length > 0) {
      throw new RbacError(
        'rbac_self_lockout',
        `this change removes your own access to manage roles (${missingAccess.join(', ')})`,
      );
    }
    await tx.run('UPDATE roles SET name = ?, description = ?, updated_at = ? WHERE id = ?', [
      next.name,
      next.description,
      stamp(),
      id,
    ]);
    for (const policy of removed)
      await tx.run('DELETE FROM role_policies WHERE role_id = ? AND policy = ?', [id, policy]);
    for (const policy of added) await tx.run('INSERT INTO role_policies (role_id, policy) VALUES (?, ?)', [id, policy]);
    if (added.length > 0 || removed.length > 0) await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'role.update',
      target: `role:${id}`,
      details: { name: next.name, added, removed },
      requestId,
    });
    return get(tx, id);
  }

  async function remove(tx, { id, actor, requestId }) {
    const role = await get(tx, id);
    if (role === null) throw new RbacError('rbac_not_found', 'No such role.');
    if (role.isSystem) throw new RbacError('rbac_immutable', 'The superuser role cannot be removed.');
    const used = await tx.get('SELECT COUNT(*) AS n FROM assignments WHERE role_id = ?', [id]);
    if (Number(used.n) > 0)
      throw new RbacError('rbac_in_use', 'The role is still assigned; revoke its assignments first.');
    await tx.run('DELETE FROM role_policies WHERE role_id = ?', [id]);
    await tx.run('DELETE FROM roles WHERE id = ?', [id]);
    await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'role.delete',
      target: `role:${id}`,
      details: { name: role.name },
      requestId,
    });
  }

  return { get, getByName, list, create, update, remove };
}
