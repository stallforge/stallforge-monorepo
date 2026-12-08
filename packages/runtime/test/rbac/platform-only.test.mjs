import assert from 'node:assert/strict';
import test from 'node:test';
import { RbacError, toHttpError } from '../../src/rbac/errors.mjs';
import { findPlatformOnlyViolations, PLATFORM_ONLY, platformOnlyIn } from '../../src/rbac/platform-only.mjs';
import { addSuperuser, makeParts, SYSTEM } from './helpers.mjs';

const code = (expected) => (error) => error.code === expected;

test('platformOnlyIn expands wildcards and leaves unrelated policies out', () => {
  assert.deepEqual(platformOnlyIn(['order:read']), []);
  assert.deepEqual(platformOnlyIn(['plugin:install']), ['plugin:install']);
  assert.deepEqual(platformOnlyIn(['plugin:*']), ['plugin:install']);
  assert.deepEqual(platformOnlyIn(['*:*']).sort(), [...PLATFORM_ONLY].sort());
  assert.ok(PLATFORM_ONLY.includes('security:write'));
});

test('a role with plugin:install assigns at platform scope and is refused at tenant or store scope', async () => {
  const t = await makeParts();
  const staff = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Ops', actor: SYSTEM }));
  const role = await t.tx((tx) =>
    t.roles.create(tx, {
      name: 'installer',
      description: '',
      policies: ['plugin:install'],
      actor: SYSTEM,
    }),
  );
  await t.tx((tx) => t.actors.assign(tx, { actorId: staff.id, roleId: role.id, actor: SYSTEM }));

  await assert.rejects(
    () =>
      t.tx((tx) =>
        t.actors.assign(tx, {
          actorId: staff.id,
          roleId: role.id,
          tenantId: 'tenant-a',
          actor: SYSTEM,
        }),
      ),
    code('rbac_platform_only'),
  );
  await assert.rejects(
    () =>
      t.tx((tx) =>
        t.actors.assign(tx, {
          actorId: staff.id,
          roleId: role.id,
          tenantId: 'tenant-a',
          storeId: 'store-a',
          actor: SYSTEM,
        }),
      ),
    code('rbac_platform_only'),
  );

  await new Promise((resolve) => setImmediate(resolve));
  const denied = await t.audit.list({ action: 'assignment.create' });
  const entries = Array.isArray(denied) ? denied : denied.entries;
  assert.ok(entries.some((entry) => entry.outcome === 'denied' && entry.details?.reason === 'platform_only'));
  await t.close();
});

test('plugin:* counts as plugin:install for the platform-only rule', async () => {
  const t = await makeParts();
  const staff = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Wild', actor: SYSTEM }));
  const role = await t.tx((tx) => t.roles.create(tx, { name: 'plugin-wild', policies: ['plugin:*'], actor: SYSTEM }));
  await assert.rejects(
    () =>
      t.tx((tx) =>
        t.actors.assign(tx, {
          actorId: staff.id,
          roleId: role.id,
          tenantId: 'tenant-b',
          actor: SYSTEM,
        }),
      ),
    (error) => error.code === 'rbac_platform_only' && /plugin:install/.test(error.message),
  );
  await t.close();
});

test('adding plugin:install to a role with a tenant assignment is refused; an unassigned role accepts it', async () => {
  const t = await makeParts();
  const staff = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Clerk', actor: SYSTEM }));
  const role = await t.tx((tx) => t.roles.create(tx, { name: 'clerk', policies: ['order:read'], actor: SYSTEM }));
  await t.tx((tx) =>
    t.actors.assign(tx, {
      actorId: staff.id,
      roleId: role.id,
      tenantId: 'tenant-c',
      actor: SYSTEM,
    }),
  );
  await assert.rejects(
    () =>
      t.tx((tx) =>
        t.roles.update(tx, {
          id: role.id,
          policies: ['order:read', 'plugin:install'],
          actor: SYSTEM,
        }),
      ),
    code('rbac_platform_only'),
  );

  const free = await t.tx((tx) => t.roles.create(tx, { name: 'free-role', policies: ['order:read'], actor: SYSTEM }));
  const updated = await t.tx((tx) =>
    t.roles.update(tx, {
      id: free.id,
      policies: ['order:read', 'plugin:install'],
      actor: SYSTEM,
    }),
  );
  assert.ok(updated.policies.includes('plugin:install'));
  await t.tx((tx) => t.actors.assign(tx, { actorId: staff.id, roleId: free.id, actor: SYSTEM }));
  await t.close();
});

test('the platform-only refusal maps to an HTTP conflict', () => {
  const mapped = toHttpError(
    new RbacError('rbac_platform_only', 'the policies plugin:install may only be assigned at platform scope'),
  );
  assert.equal(mapped.status, 409);
  assert.equal(mapped.code, 'conflict');
});

test('findPlatformOnlyViolations lists existing tenant-scoped assignments without changing them', async () => {
  const t = await makeParts();
  await addSuperuser(t);
  const staff = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Legacy', actor: SYSTEM }));
  const role = await t.tx((tx) =>
    t.roles.create(tx, { name: 'legacy-install', policies: ['order:read'], actor: SYSTEM }),
  );
  await t.tx((tx) =>
    t.actors.assign(tx, {
      actorId: staff.id,
      roleId: role.id,
      tenantId: 'tenant-legacy',
      actor: SYSTEM,
    }),
  );
  // Seed a violation the way an older deployment might have left one (direct policy insert after assign).
  await t.tx(async (tx) => {
    await tx.run('INSERT INTO role_policies (role_id, policy) VALUES (?, ?)', [role.id, 'plugin:install']);
  });
  const found = await findPlatformOnlyViolations(t.store);
  assert.equal(found.length, 1);
  assert.equal(found[0].role_name, 'legacy-install');
  assert.deepEqual(found[0].policies, ['plugin:install']);
  assert.equal(found[0].scope, 'tenant:tenant-legacy');
  const stillThere = await t.store.get('SELECT id FROM assignments WHERE role_id = ?', [role.id]);
  assert.ok(stillThere);
  await t.close();
});
