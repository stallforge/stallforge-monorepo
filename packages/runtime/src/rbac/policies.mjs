// The policy registry (who owns each declared policy) and the idempotent seed of the superuser role and the core policies.
import { newId, nowIso } from '../store/normalize.mjs';
import { RbacError } from './errors.mjs';
import { parsePolicy, SUPERUSER_ROLE } from './policy.mjs';

export const CORE_POLICIES = Object.freeze([
  'system:read',
  'system:maintenance',
  'metrics:read',
  'role:read',
  'role:write',
  'actor:read',
  'actor:write',
  'assignment:write',
  'apikey:read',
  'apikey:write',
  'keys:read',
  'keys:write',
  'media:write',
  'setting:read',
  'setting:write',
  'tenant:read',
  'tenant:write',
  'series:read',
  'series:write',
  'audit:read',
  'job:read',
  'screen:read',
  'screen:write',
  'security:write',
]);
const OWNER = /^[a-z][a-z0-9_-]{0,63}$/;
const who = (actor) => (actor ? { type: actor.type, id: actor.id } : { type: 'system' });

export function createPolicies({ audit, clock = () => new Date() }) {
  const stamp = () => nowIso(clock());

  // A manifest declares concrete policies; one that another owner already declared is refused so a plugin cannot take over a core name.
  async function register(tx, { owner, policies, actor, requestId }) {
    if (typeof owner !== 'string' || !OWNER.test(owner))
      throw new RbacError('rbac_invalid', 'the owner is core or a plugin name');
    if (!Array.isArray(policies) || policies.length > 500)
      throw new RbacError('rbac_invalid', 'policies must be a list of at most 500 entries');
    const added = [];
    for (const policy of new Set(policies)) {
      const parsed = parsePolicy(policy);
      if (parsed === null || parsed.all || parsed.operation === '*')
        throw new RbacError(
          'rbac_invalid',
          `"${String(policy).slice(0, 80)}" is not a concrete resource:operation policy`,
        );
      const existing = await tx.get('SELECT owner FROM policy_registry WHERE policy = ?', [policy]);
      if (existing !== null) {
        if (existing.owner !== owner)
          throw new RbacError('rbac_exists', `The policy ${policy} is already declared by ${existing.owner}.`);
        continue;
      }
      await tx.run(
        'INSERT INTO policy_registry (policy, resource, operation, owner, registered_at) VALUES (?, ?, ?, ?, ?)',
        [policy, parsed.resource, parsed.operation, owner, stamp()],
      );
      added.push(policy);
    }
    if (added.length > 0)
      await audit.record(tx, {
        actor: who(actor),
        action: 'policy.register',
        target: `owner:${owner}`,
        details: { owner, added: added.slice(0, 100) },
        requestId,
      });
    return { added };
  }

  const list = async (reader, { owner } = {}) =>
    owner === undefined
      ? reader.all('SELECT policy, resource, operation, owner FROM policy_registry ORDER BY policy')
      : reader.all('SELECT policy, resource, operation, owner FROM policy_registry WHERE owner = ? ORDER BY policy', [
          owner,
        ]);

  async function seedCore(tx, { requestId } = {}) {
    let role = await tx.get('SELECT id FROM roles WHERE name = ?', [SUPERUSER_ROLE]);
    if (role === null) {
      const id = newId();
      const now = stamp();
      await tx.run(
        'INSERT INTO roles (id, name, description, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, SUPERUSER_ROLE, 'Full access. Cannot be changed.', 1, now, now],
      );
      await tx.run('INSERT INTO role_policies (role_id, policy) VALUES (?, ?)', [id, '*:*']);
      await audit.record(tx, {
        actor: { type: 'system' },
        action: 'role.create',
        target: `role:${id}`,
        details: { name: SUPERUSER_ROLE, system: true },
        requestId,
      });
      role = { id };
    }
    await register(tx, { owner: 'core', policies: CORE_POLICIES, actor: { type: 'system' }, requestId });
    return { superuserRoleId: role.id };
  }

  return { register, list, seedCore };
}
