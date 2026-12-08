// Actors (staff, team, api-key, partner), their role assignments and the last-superuser guard.
import { newId, nowIso } from '../store/normalize.mjs';
import { RbacError } from './errors.mjs';
import { platformOnlyIn } from './platform-only.mjs';
import { SUPERUSER_ROLE, scopeKeyOf } from './policy.mjs';

const TYPES = ['staff', 'team', 'api-key', 'partner'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DIMENSION = /^[a-z][a-z0-9_]{0,31}$/;
const VALUE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const invalid = (message) => new RbacError('rbac_invalid', message);
const who = (actor) => (actor ? { type: actor.type, id: actor.id } : { type: 'system' });

/** Normalize narrowing to a sorted object of dimension to unique sorted values, or null. */
export function cleanNarrowing(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input))
    throw invalid('narrowing is an object of dimension to value list');
  const names = Object.keys(input).sort();
  if (names.length === 0) return null;
  if (names.length > 4) throw invalid('narrowing accepts at most 4 dimensions');
  const out = {};
  for (const name of names) {
    const list = input[name];
    if (!DIMENSION.test(name)) throw invalid(`"${name.slice(0, 40)}" is not a dimension name`);
    if (
      !Array.isArray(list) ||
      list.length < 1 ||
      list.length > 100 ||
      !list.every((v) => typeof v === 'string' && VALUE.test(v))
    ) {
      throw invalid(`narrowing.${name} needs 1 to 100 values of letters, digits, dots, colons, hyphens or underscores`);
    }
    out[name] = [...new Set(list)].sort();
  }
  return out;
}
const view = (row) =>
  row === null
    ? null
    : {
        id: row.id,
        type: row.actor_type,
        displayName: row.display_name,
        status: row.status,
        createdAt: row.created_at,
      };
const ACTOR = 'SELECT id, actor_type, display_name, status, created_at FROM actors';

export function createActors({ audit, bump, clock = () => new Date() }) {
  const stamp = () => nowIso(clock());
  const get = async (reader, id) => view(await reader.get(`${ACTOR} WHERE id = ?`, [id]));
  const list = async (reader, { type } = {}) =>
    (type === undefined
      ? await reader.all(`${ACTOR} ORDER BY created_at, id LIMIT 500`)
      : await reader.all(`${ACTOR} WHERE actor_type = ? ORDER BY created_at, id LIMIT 500`, [type])
    ).map(view);

  // Call BEFORE the mutation inside its transaction. The transaction is `BEGIN IMMEDIATE`, so two parallel demotions are serialized
  // and the second sees the first. Passing the actor removes all of its superuser assignments; passing an assignment removes that one.
  async function assertNotLastSuperuser(tx, { actorId, assignmentId }) {
    const rows = await tx.all(
      `SELECT asg.id AS assignment_id, asg.actor_id AS actor_id FROM assignments asg
       JOIN roles r ON r.id = asg.role_id JOIN actors a ON a.id = asg.actor_id
       WHERE r.name = ? AND r.is_system = 1 AND asg.scope_key = ? AND asg.narrowing_json IS NULL AND a.status = 'active'`,
      [SUPERUSER_ROLE, 'platform'],
    );
    const hit = (row) => (actorId === undefined ? row.assignment_id === assignmentId : row.actor_id === actorId);
    const remaining = rows.filter((row) => !hit(row));
    if (remaining.length < rows.length && remaining.length === 0) {
      throw new RbacError('rbac_last_superuser', 'The last superuser cannot be removed, disabled or demoted.');
    }
  }

  async function create(tx, { type, id = newId(), displayName, actor, requestId }) {
    if (!TYPES.includes(type)) throw invalid(`the actor type must be one of ${TYPES.join(', ')}`);
    if (typeof id !== 'string' || !ID.test(id)) throw invalid('the actor id is not valid');
    if (typeof displayName !== 'string' || displayName.trim() === '' || displayName.length > 200)
      throw invalid('the display name has 1 to 200 characters');
    if ((await tx.get('SELECT id FROM actors WHERE id = ?', [id])) !== null)
      throw new RbacError('rbac_exists', 'An actor with this id already exists.');
    const now = stamp();
    await tx.run(
      'INSERT INTO actors (id, actor_type, display_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, type, displayName.trim(), 'active', now, now],
    );
    await audit.record(tx, {
      actor: who(actor),
      action: 'actor.create',
      target: `actor:${id}`,
      details: { type },
      requestId,
    });
    return get(tx, id);
  }

  async function setStatus(tx, { id, status, actor, requestId }) {
    if (status !== 'active' && status !== 'disabled') throw invalid('the status is active or disabled');
    if ((await get(tx, id)) === null) throw new RbacError('rbac_not_found', 'No such actor.');
    if (status === 'disabled') await assertNotLastSuperuser(tx, { actorId: id });
    await tx.run('UPDATE actors SET status = ?, updated_at = ? WHERE id = ?', [status, stamp(), id]);
    await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'actor.status',
      target: `actor:${id}`,
      details: { status },
      requestId,
    });
  }

  async function remove(tx, { id, actor, requestId }) {
    if ((await get(tx, id)) === null) throw new RbacError('rbac_not_found', 'No such actor.');
    await assertNotLastSuperuser(tx, { actorId: id });
    await tx.run('DELETE FROM assignments WHERE actor_id = ?', [id]);
    await tx.run('DELETE FROM api_keys WHERE id = ?', [id]);
    await tx.run('DELETE FROM actors WHERE id = ?', [id]);
    await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'actor.delete',
      target: `actor:${id}`,
      details: {},
      requestId,
    });
  }

  // One assignment per actor, role and scope. Changing a narrowing means revoke and assign again.
  async function assign(tx, { actorId, roleId, tenantId = null, storeId = null, narrowing, actor, requestId }) {
    const target = await get(tx, actorId);
    if (target === null) throw new RbacError('rbac_not_found', 'No such actor.');
    const role = await tx.get('SELECT id, is_system FROM roles WHERE id = ?', [roleId]);
    if (role === null) throw new RbacError('rbac_not_found', 'No such role.');
    for (const part of [tenantId, storeId])
      if (part !== null && (typeof part !== 'string' || !ID.test(part)))
        throw invalid('scope ids are 1 to 64 letters, digits, hyphens or underscores');
    const narrow = cleanNarrowing(narrowing);
    if (role.is_system === 1) {
      if (actor?.superuser !== true && actor?.type !== 'system')
        throw new RbacError('rbac_forbidden', 'Only a superuser can give the superuser role.');
      if (target.type !== 'staff' || tenantId !== null || storeId !== null)
        throw invalid('The superuser role can only be given to a staff actor at platform scope.');
      if (narrow !== null) throw invalid('The superuser role cannot be narrowed.');
    }
    const policies = (await tx.all('SELECT policy FROM role_policies WHERE role_id = ? ORDER BY policy', [roleId])).map(
      (row) => row.policy,
    );
    const platformOnly = platformOnlyIn(policies);
    if (platformOnly.length > 0 && (tenantId !== null || storeId !== null)) {
      const named = platformOnly.join(', ');
      // Record after the surrounding transaction rolls back; recordNow cannot nest.
      const denial = {
        actor: who(actor),
        action: 'assignment.create',
        target: `actor:${actorId}`,
        outcome: 'denied',
        details: { role_id: roleId, policies: platformOnly, reason: 'platform_only' },
        requestId,
      };
      setImmediate(() => {
        audit.recordNow(denial).catch(() => {});
      });
      throw new RbacError('rbac_platform_only', `the policies ${named} may only be assigned at platform scope`);
    }
    const scopeKey = scopeKeyOf(tenantId, storeId);
    if (
      (await tx.get('SELECT id FROM assignments WHERE actor_id = ? AND role_id = ? AND scope_key = ?', [
        actorId,
        roleId,
        scopeKey,
      ])) !== null
    ) {
      throw new RbacError('rbac_exists', 'The actor already holds this role at this scope.');
    }
    const id = newId();
    await tx.run(
      'INSERT INTO assignments (id, actor_id, role_id, scope_key, tenant_id, store_id, narrowing_json, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        actorId,
        roleId,
        scopeKey,
        tenantId,
        storeId,
        narrow === null ? null : JSON.stringify(narrow),
        stamp(),
        actor?.id ?? null,
      ],
    );
    await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'assignment.create',
      target: `assignment:${id}`,
      details: { actor_id: actorId, role_id: roleId, scope: scopeKey, narrowing: narrow },
      requestId,
    });
    return { id, actorId, roleId, scopeKey, tenantId, storeId, narrowing: narrow };
  }

  async function revokeAssignment(tx, { id, actor, requestId }) {
    const row = await tx.get('SELECT id, actor_id, role_id, scope_key FROM assignments WHERE id = ?', [id]);
    if (row === null) throw new RbacError('rbac_not_found', 'No such assignment.');
    await assertNotLastSuperuser(tx, { assignmentId: id });
    await tx.run('DELETE FROM assignments WHERE id = ?', [id]);
    await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'assignment.delete',
      target: `assignment:${id}`,
      details: { actor_id: row.actor_id, role_id: row.role_id, scope: row.scope_key },
      requestId,
    });
  }

  const listAssignments = async (reader, { actorId }) =>
    (
      await reader.all(
        'SELECT id, actor_id, role_id, scope_key, tenant_id, store_id, narrowing_json FROM assignments WHERE actor_id = ? ORDER BY created_at, id',
        [actorId],
      )
    ).map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      roleId: row.role_id,
      scopeKey: row.scope_key,
      tenantId: row.tenant_id,
      storeId: row.store_id,
      narrowing: row.narrowing_json === null ? null : JSON.parse(row.narrowing_json),
    }));

  return { create, get, list, setStatus, remove, assign, revokeAssignment, listAssignments, assertNotLastSuperuser };
}
