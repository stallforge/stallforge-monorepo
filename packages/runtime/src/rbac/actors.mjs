// Actors (staff, team, api-key, partner), their role assignments and the last-superuser guard.
import { newId, nowIso } from '../store/normalize.mjs';
import { RbacError } from './errors.mjs';
import { SUPERUSER_ROLE, scopeKeyOf } from './policy.mjs';

const TYPES = ['staff', 'team', 'api-key', 'partner'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const invalid = (message) => new RbacError('rbac_invalid', message);
const who = (actor) => (actor ? { type: actor.type, id: actor.id } : { type: 'system' });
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
       WHERE r.name = ? AND r.is_system = 1 AND asg.scope_key = ? AND a.status = 'active'`,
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

  async function assign(tx, { actorId, roleId, tenantId = null, storeId = null, actor, requestId }) {
    const target = await get(tx, actorId);
    if (target === null) throw new RbacError('rbac_not_found', 'No such actor.');
    const role = await tx.get('SELECT id, is_system FROM roles WHERE id = ?', [roleId]);
    if (role === null) throw new RbacError('rbac_not_found', 'No such role.');
    for (const part of [tenantId, storeId])
      if (part !== null && (typeof part !== 'string' || !ID.test(part)))
        throw invalid('scope ids are 1 to 64 letters, digits, hyphens or underscores');
    if (role.is_system === 1) {
      if (actor?.superuser !== true && actor?.type !== 'system')
        throw new RbacError('rbac_forbidden', 'Only a superuser can give the superuser role.');
      if (target.type !== 'staff' || tenantId !== null || storeId !== null)
        throw invalid('The superuser role can only be given to a staff actor at platform scope.');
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
      'INSERT INTO assignments (id, actor_id, role_id, scope_key, tenant_id, store_id, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, actorId, roleId, scopeKey, tenantId, storeId, stamp(), actor?.id ?? null],
    );
    await bump(tx);
    await audit.record(tx, {
      actor: who(actor),
      action: 'assignment.create',
      target: `assignment:${id}`,
      details: { actor_id: actorId, role_id: roleId, scope: scopeKey },
      requestId,
    });
    return { id, actorId, roleId, scopeKey, tenantId, storeId };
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
        'SELECT id, actor_id, role_id, scope_key, tenant_id, store_id FROM assignments WHERE actor_id = ? ORDER BY created_at, id',
        [actorId],
      )
    ).map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      roleId: row.role_id,
      scopeKey: row.scope_key,
      tenantId: row.tenant_id,
      storeId: row.store_id,
    }));

  return { create, get, list, setStatus, remove, assign, revokeAssignment, listAssignments, assertNotLastSuperuser };
}
