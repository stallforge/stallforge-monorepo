import assert from 'node:assert/strict';
import test from 'node:test';
import { addSuperuser, makeParts, SYSTEM } from './helpers.mjs';

const count = async (t, action) =>
  Number((await t.store.get('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?', [action])).n);
const code = (expected) => (error) => error.code === expected;

test('roles hold allow-only policies; wildcard and malformed rules are enforced; a role may name an unregistered policy', async () => {
  const t = await makeParts();
  try {
    const editor = await t.tx((tx) =>
      t.roles.create(tx, { name: 'editor', policies: ['product:*', 'order:read', 'plugin-x:publish'], actor: SYSTEM }),
    );
    assert.deepEqual(editor.policies, ['order:read', 'plugin-x:publish', 'product:*']);
    assert.equal(
      (await t.policies.list(t.store, { owner: 'plugin-x' })).length,
      0,
      'nothing registered, still accepted',
    );
    let n = 0;
    for (const bad of [['*:*'], ['*:read'], ['a:b:c'], ['Product:read'], ['product:'], [''], ['product']]) {
      n += 1;
      await assert.rejects(
        t.tx((tx) => t.roles.create(tx, { name: `bad-${n}`, policies: bad })),
        code('rbac_invalid'),
        JSON.stringify(bad),
      );
    }
    for (const name of ['superuser', 'A', 'x'])
      await assert.rejects(
        t.tx((tx) => t.roles.create(tx, { name, policies: [] })),
        code('rbac_invalid'),
        name,
      );
    await assert.rejects(
      t.tx((tx) => t.roles.create(tx, { name: 'editor', policies: [] })),
      code('rbac_exists'),
    );
    await assert.rejects(
      t.tx((tx) => t.roles.remove(tx, { id: 'missing' })),
      code('rbac_not_found'),
    );
  } finally {
    await t.close();
  }
});

test('actors of all four types can be created and hold roles; grants follow assignments and scope; bad input is refused', async () => {
  const t = await makeParts();
  try {
    const role = await t.tx((tx) => t.roles.create(tx, { name: 'reader', policies: ['order:read'], actor: SYSTEM }));
    const made = {};
    for (const type of ['staff', 'team', 'api-key', 'partner'])
      made[type] = await t.tx((tx) => t.actors.create(tx, { type, displayName: `A ${type}`, actor: SYSTEM }));
    await assert.rejects(
      t.tx((tx) => t.actors.create(tx, { type: 'robot', displayName: 'x' })),
      code('rbac_invalid'),
    );
    for (const type of Object.keys(made))
      assert.equal(await t.authorize({ id: made[type].id, type }, 'order:read'), false, 'deny by default');
    await t.tx((tx) => t.actors.assign(tx, { actorId: made.staff.id, roleId: role.id, actor: SYSTEM }));
    await t.tx((tx) => t.actors.assign(tx, { actorId: made.team.id, roleId: role.id, tenantId: 'T1', actor: SYSTEM }));
    assert.equal(
      await t.authorize({ id: made.staff.id, type: 'staff' }, 'order:read', { scope: { store_id: 'S1' } }),
      true,
    );
    assert.equal(
      await t.authorize({ id: made.team.id, type: 'team' }, 'order:read', { scope: { tenant_id: 'T1' } }),
      true,
    );
    assert.equal(
      await t.authorize({ id: made.team.id, type: 'team' }, 'order:read', { scope: { tenant_id: 'T2' } }),
      false,
    );
    await assert.rejects(
      t.tx((tx) => t.actors.assign(tx, { actorId: made.staff.id, roleId: role.id, actor: SYSTEM })),
      code('rbac_exists'),
    );
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, { actorId: made.staff.id, roleId: role.id, tenantId: 'bad id!', actor: SYSTEM }),
      ),
      code('rbac_invalid'),
    );
    await assert.rejects(
      t.tx((tx) => t.actors.assign(tx, { actorId: 'missing', roleId: role.id, actor: SYSTEM })),
      code('rbac_not_found'),
    );
    assert.equal((await t.actors.list(t.store, { type: 'team' })).length, 1);
  } finally {
    await t.close();
  }
});

test('role updates, revocations and status changes take effect on the next call, and a rolled-back change leaves the grant', async () => {
  const t = await makeParts();
  try {
    const role = await t.tx((tx) =>
      t.roles.create(tx, { name: 'editor', policies: ['product:*', 'order:read'], actor: SYSTEM }),
    );
    const staff = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'S', actor: SYSTEM }));
    const who = { id: staff.id, type: 'staff' };
    const given = await t.tx((tx) => t.actors.assign(tx, { actorId: staff.id, roleId: role.id, actor: SYSTEM }));
    assert.equal(await t.authorize(who, 'product:update'), true);
    await t.tx((tx) => t.roles.update(tx, { id: role.id, policies: ['order:read'], actor: SYSTEM }));
    assert.deepEqual([await t.authorize(who, 'product:update'), await t.authorize(who, 'order:read')], [false, true]);
    await assert.rejects(
      t.tx(async (tx) => {
        await t.actors.revokeAssignment(tx, { id: given.id, actor: SYSTEM });
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(await t.authorize(who, 'order:read'), true);
    await t.tx((tx) => t.actors.setStatus(tx, { id: staff.id, status: 'disabled', actor: SYSTEM }));
    assert.equal(await t.authorize(who, 'order:read'), false);
    await t.tx((tx) => t.actors.setStatus(tx, { id: staff.id, status: 'active', actor: SYSTEM }));
    assert.equal(await t.authorize(who, 'order:read'), true);
    await assert.rejects(
      t.tx((tx) => t.roles.remove(tx, { id: role.id })),
      code('rbac_in_use'),
    );
    await t.tx((tx) => t.actors.revokeAssignment(tx, { id: given.id, actor: SYSTEM }));
    assert.equal(await t.authorize(who, 'order:read'), false);
    await t.tx((tx) => t.roles.remove(tx, { id: role.id, actor: SYSTEM }));
  } finally {
    await t.close();
  }
});

test('the superuser role is seeded and immutable, only for staff at platform scope, only from a superuser or the system', async () => {
  const t = await makeParts();
  try {
    const seeded = await t.roles.getByName(t.store, 'superuser');
    assert.deepEqual([seeded.isSystem, seeded.policies], [true, ['*:*']]);
    await assert.rejects(
      t.tx((tx) => t.roles.update(tx, { id: t.superuserRoleId, policies: ['order:read'] })),
      code('rbac_immutable'),
    );
    await assert.rejects(
      t.tx((tx) => t.roles.remove(tx, { id: t.superuserRoleId })),
      code('rbac_immutable'),
    );
    const team = await t.tx((tx) => t.actors.create(tx, { type: 'team', displayName: 'T', actor: SYSTEM }));
    const staff = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'S', actor: SYSTEM }));
    await assert.rejects(
      t.tx((tx) => t.actors.assign(tx, { actorId: team.id, roleId: t.superuserRoleId, actor: SYSTEM })),
      code('rbac_invalid'),
    );
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, { actorId: staff.id, roleId: t.superuserRoleId, tenantId: 'T1', actor: SYSTEM }),
      ),
      code('rbac_invalid'),
    );
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, { actorId: staff.id, roleId: t.superuserRoleId, actor: { type: 'staff', id: 'x' } }),
      ),
      code('rbac_forbidden'),
    );
    await t.tx((tx) =>
      t.actors.assign(tx, {
        actorId: staff.id,
        roleId: t.superuserRoleId,
        actor: { type: 'staff', id: 'y', superuser: true },
      }),
    );
    assert.equal(
      await t.authorize({ id: staff.id, type: 'staff' }, 'anything:goes', { scope: { store_id: 'S9' } }),
      true,
    );
    const again = await t.tx((tx) => t.policies.seedCore(tx));
    assert.equal(again.superuserRoleId, t.superuserRoleId);
    assert.equal((await t.roles.list(t.store)).filter((role) => role.name === 'superuser').length, 1);
  } finally {
    await t.close();
  }
});

test('the last superuser cannot be removed, disabled, revoked or demoted; two parallel demotions leave exactly one', async () => {
  const t = await makeParts();
  try {
    const a = await addSuperuser(t, 'A');
    const rowOf = async (actorId) => (await t.actors.listAssignments(t.store, { actorId }))[0];
    const rowA = await rowOf(a.id);
    await assert.rejects(
      t.tx((tx) => t.actors.setStatus(tx, { id: a.id, status: 'disabled' })),
      code('rbac_last_superuser'),
    );
    await assert.rejects(
      t.tx((tx) => t.actors.remove(tx, { id: a.id })),
      code('rbac_last_superuser'),
    );
    await assert.rejects(
      t.tx((tx) => t.actors.revokeAssignment(tx, { id: rowA.id })),
      code('rbac_last_superuser'),
    );
    assert.equal(await t.authorize({ id: a.id, type: 'staff' }, 'any:thing'), true);
    const b = await addSuperuser(t, 'B');
    const rowB = await rowOf(b.id);
    const settled = await Promise.allSettled([
      t.tx((tx) => t.actors.revokeAssignment(tx, { id: rowA.id })),
      t.tx((tx) => t.actors.revokeAssignment(tx, { id: rowB.id })),
    ]);
    assert.deepEqual(settled.map((item) => item.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(settled.find((item) => item.status === 'rejected').reason.code, 'rbac_last_superuser');
    assert.equal(
      Number((await t.store.get('SELECT COUNT(*) AS n FROM assignments WHERE role_id = ?', [t.superuserRoleId])).n),
      1,
    );
    const survivor = (await rowOf(a.id)) ? a : b;
    await assert.rejects(
      t.tx((tx) => t.actors.assertNotLastSuperuser(tx, { actorId: survivor.id })),
      code('rbac_last_superuser'),
    );
    const plain = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'P', actor: SYSTEM }));
    await t.tx((tx) => t.actors.assertNotLastSuperuser(tx, { actorId: plain.id }));
    await t.tx((tx) => t.actors.remove(tx, { id: (survivor === a ? b : a).id, actor: SYSTEM }));
  } finally {
    await t.close();
  }
});

test('every change is audited in its own transaction; a rolled-back change leaves no entry and no secret-like detail', async () => {
  const t = await makeParts();
  try {
    const before = await count(t, 'role.create');
    await assert.rejects(
      t.tx(async (tx) => {
        await t.roles.create(tx, { name: 'ghost', policies: ['order:read'], actor: SYSTEM });
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(await count(t, 'role.create'), before);
    const role = await t.tx((tx) => t.roles.create(tx, { name: 'editor', policies: ['order:read'], actor: SYSTEM }));
    assert.equal(await count(t, 'role.create'), before + 1);
    await t.tx((tx) => t.roles.update(tx, { id: role.id, policies: ['order:read', 'order:write'], actor: SYSTEM }));
    const row = await t.store.get("SELECT details_json FROM audit_log WHERE action = 'role.update'");
    assert.deepEqual(JSON.parse(row.details_json).added, ['order:write']);
    const staff = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'S', actor: SYSTEM }));
    await t.tx((tx) => t.actors.assign(tx, { actorId: staff.id, roleId: role.id, actor: SYSTEM }));
    assert.equal(await count(t, 'assignment.create'), 1);
  } finally {
    await t.close();
  }
});

test('the policy registry records owners, is idempotent for one owner, and refuses a takeover or a wildcard', async () => {
  const t = await makeParts();
  try {
    assert.deepEqual(
      (
        await t.tx((tx) =>
          t.policies.register(tx, { owner: 'plugin-x', policies: ['shipping:read', 'shipping:create'] }),
        )
      ).added.sort(),
      ['shipping:create', 'shipping:read'],
    );
    assert.deepEqual(
      (await t.tx((tx) => t.policies.register(tx, { owner: 'plugin-x', policies: ['shipping:read'] }))).added,
      [],
    );
    await assert.rejects(
      t.tx((tx) => t.policies.register(tx, { owner: 'plugin-y', policies: ['shipping:read'] })),
      code('rbac_exists'),
    );
    await assert.rejects(
      t.tx((tx) => t.policies.register(tx, { owner: 'plugin-y', policies: ['system:read'] })),
      code('rbac_exists'),
    );
    for (const bad of ['shipping:*', '*:*', 'nope'])
      await assert.rejects(
        t.tx((tx) => t.policies.register(tx, { owner: 'plugin-y', policies: [bad] })),
        code('rbac_invalid'),
        bad,
      );
    assert.ok((await t.policies.list(t.store, { owner: 'core' })).some((row) => row.policy === 'metrics:read'));
    const coreNames = new Set((await t.policies.list(t.store, { owner: 'core' })).map((row) => row.policy));
    for (const name of ['audit:read', 'job:read', 'screen:read', 'screen:write', 'security:write']) {
      assert.ok(coreNames.has(name), name);
    }
  } finally {
    await t.close();
  }
});
