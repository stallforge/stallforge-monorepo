import assert from 'node:assert/strict';
import test from 'node:test';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { call, makeLayer } from '../http/helpers.mjs';
import { makeParts, makeRbac, SYSTEM, seedRows } from './helpers.mjs';

test('narrowing allows matching regions and denies missing or foreign values', async () => {
  const t = await makeParts();
  try {
    const role = await t.tx((tx) => t.roles.create(tx, { name: 'reporter', policies: ['report:read'], actor: SYSTEM }));
    const actor = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Rep', actor: SYSTEM }));
    await t.tx((tx) =>
      t.actors.assign(tx, {
        actorId: actor.id,
        roleId: role.id,
        narrowing: { region: ['eu-west', 'us-east'] },
        actor: SYSTEM,
      }),
    );

    const staff = { id: actor.id, type: 'staff' };
    assert.equal(await t.authorize(staff, 'report:read', { scope: { narrow: { region: 'eu-west' } } }), true);
    assert.equal(await t.authorize(staff, 'report:read', { scope: { narrow: { region: 'ap-south' } } }), false);
    assert.equal(await t.authorize(staff, 'report:read', { scope: {} }), false);
    assert.equal(await t.authorize(staff, 'report:read', { scope: { narrow: { sales_channel: 'web' } } }), false);
    assert.equal(
      await t.authorize(staff, 'report:read', { scope: { narrow: { region: ['eu-west', 'ap-south'] } } }),
      false,
    );
    assert.equal(
      await t.authorize(staff, 'report:read', { scope: { narrow: { region: ['eu-west', 'us-east'] } } }),
      true,
    );

    const listed = await t.actors.listAssignments(t.store, { actorId: actor.id });
    assert.deepEqual(listed[0].narrowing, { region: ['eu-west', 'us-east'] });
  } finally {
    await t.close();
  }
});

test('unnarrowed assignments still allow any request and two dimensions both match', async () => {
  const t = await makeParts();
  try {
    const role = await t.tx((tx) => t.roles.create(tx, { name: 'open', policies: ['report:read'], actor: SYSTEM }));
    const open = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Open', actor: SYSTEM }));
    await t.tx((tx) => t.actors.assign(tx, { actorId: open.id, roleId: role.id, actor: SYSTEM }));
    assert.equal(await t.authorize({ id: open.id, type: 'staff' }, 'report:read', { scope: {} }), true);

    const dual = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Dual', actor: SYSTEM }));
    await t.tx((tx) =>
      t.actors.assign(tx, {
        actorId: dual.id,
        roleId: role.id,
        narrowing: { region: ['eu-west'], sales_channel: ['web'] },
        actor: SYSTEM,
      }),
    );
    const staff = { id: dual.id, type: 'staff' };
    assert.equal(
      await t.authorize(staff, 'report:read', { scope: { narrow: { region: 'eu-west', sales_channel: 'web' } } }),
      true,
    );
    assert.equal(
      await t.authorize(staff, 'report:read', { scope: { narrow: { region: 'eu-west', sales_channel: 'pos' } } }),
      false,
    );
  } finally {
    await t.close();
  }
});

test('assignment validation refuses empty lists, bad names and superuser narrowing', async () => {
  const t = await makeParts();
  try {
    const role = await t.tx((tx) => t.roles.create(tx, { name: 'reporter', policies: ['report:read'], actor: SYSTEM }));
    const actor = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Rep', actor: SYSTEM }));
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, { actorId: actor.id, roleId: role.id, narrowing: { region: [] }, actor: SYSTEM }),
      ),
      (error) => error.code === 'rbac_invalid',
    );
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, { actorId: actor.id, roleId: role.id, narrowing: { Region: ['eu'] }, actor: SYSTEM }),
      ),
      (error) => error.code === 'rbac_invalid',
    );
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, {
          actorId: actor.id,
          roleId: role.id,
          narrowing: { a: ['1'], b: ['1'], c: ['1'], d: ['1'], e: ['1'] },
          actor: SYSTEM,
        }),
      ),
      (error) => error.code === 'rbac_invalid',
    );
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, {
          actorId: actor.id,
          roleId: role.id,
          narrowing: { region: ['x'.repeat(65)] },
          actor: SYSTEM,
        }),
      ),
      (error) => error.code === 'rbac_invalid',
    );

    const root = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Boss', actor: SYSTEM }));
    await assert.rejects(
      t.tx((tx) =>
        t.actors.assign(tx, {
          actorId: root.id,
          roleId: t.superuserRoleId,
          narrowing: { region: ['eu-west'] },
          actor: SYSTEM,
        }),
      ),
      (error) => error.code === 'rbac_invalid',
    );
  } finally {
    await t.close();
  }
});

test('store scope still applies with narrowing and seedRows without narrowing stay open', async () => {
  const t = await makeParts();
  try {
    const role = await t.tx((tx) => t.roles.create(tx, { name: 'local', policies: ['report:read'], actor: SYSTEM }));
    const actor = await t.tx((tx) => t.actors.create(tx, { type: 'staff', displayName: 'Local', actor: SYSTEM }));
    await t.tx((tx) =>
      t.actors.assign(tx, {
        actorId: actor.id,
        roleId: role.id,
        tenantId: 't1',
        storeId: 's1',
        narrowing: { region: ['eu-west'] },
        actor: SYSTEM,
      }),
    );
    const staff = { id: actor.id, type: 'staff' };
    assert.equal(
      await t.authorize(staff, 'report:read', {
        scope: { tenant_id: 't1', store_id: 's1', narrow: { region: 'eu-west' } },
      }),
      true,
    );
    assert.equal(
      await t.authorize(staff, 'report:read', {
        scope: { tenant_id: 't1', store_id: 's2', narrow: { region: 'eu-west' } },
      }),
      false,
    );

    const seeded = await seedRows(t, { policies: ['report:read'] });
    assert.equal(await t.authorize(seeded.actor, 'report:read', { scope: {} }), true);
  } finally {
    await t.close();
  }
});

test('ctx.can allows a narrowed assignment inside its scope and denies outside it', async () => {
  const harness = await makeRbac();
  try {
    const role = await harness.tx((tx) =>
      harness.rbac.roles.create(tx, { name: 'reporter', policies: ['report:read'], actor: SYSTEM }),
    );
    const staff = await harness.tx((tx) =>
      harness.rbac.actors.create(tx, { type: 'staff', displayName: 'NarrowCan', actor: SYSTEM }),
    );
    await harness.tx((tx) =>
      harness.rbac.actors.assign(tx, {
        actorId: staff.id,
        roleId: role.id,
        narrowing: { region: ['eu-west'] },
        actor: SYSTEM,
      }),
    );

    const actors = new Map([['narrow', { id: staff.id, type: 'staff' }]]);
    const authenticate = harness.rbac.withPermissions(async (input) => actors.get(input.headers['x-actor']) ?? null);
    const routes = [
      defineRoute({
        method: 'GET',
        path: '/api/test/can-narrow',
        stages: STAGES,
        policy: { authenticated: true },
        schema: {
          query: {
            type: 'object',
            additionalProperties: false,
            properties: { region: { type: 'string', minLength: 1, maxLength: 64 } },
          },
        },
        handler: async (ctx) => {
          const region = ctx.query.region;
          const allowed = await ctx.can('report:read', { narrow: { region } });
          return { body: { allowed } };
        },
      }),
    ];
    const { layer } = makeLayer(routes, { authorize: harness.rbac.authorize, authenticate });

    const inside = await call(layer, 'GET', '/api/test/can-narrow?region=eu-west', {
      headers: { 'x-actor': 'narrow' },
    });
    assert.equal(inside.status, 200);
    assert.equal(inside.json.allowed, true);

    const outside = await call(layer, 'GET', '/api/test/can-narrow?region=ap-south', {
      headers: { 'x-actor': 'narrow' },
    });
    assert.equal(outside.status, 200);
    assert.equal(outside.json.allowed, false);
  } finally {
    await harness.close();
  }
});

test('a route scope hook enforces narrowing', async () => {
  const harness = await makeRbac();
  try {
    const role = await harness.tx((tx) =>
      harness.rbac.roles.create(tx, { name: 'reporter', policies: ['report:read'], actor: SYSTEM }),
    );
    const narrowed = await harness.tx((tx) =>
      harness.rbac.actors.create(tx, { type: 'staff', displayName: 'Narrow', actor: SYSTEM }),
    );
    await harness.tx((tx) =>
      harness.rbac.actors.assign(tx, {
        actorId: narrowed.id,
        roleId: role.id,
        narrowing: { region: ['eu-west'] },
        actor: SYSTEM,
      }),
    );
    const open = await harness.tx((tx) =>
      harness.rbac.actors.create(tx, { type: 'staff', displayName: 'Open', actor: SYSTEM }),
    );
    await harness.tx((tx) => harness.rbac.actors.assign(tx, { actorId: open.id, roleId: role.id, actor: SYSTEM }));

    const staff = new Map([
      ['narrow', { id: narrowed.id, type: 'staff' }],
      ['open', { id: open.id, type: 'staff' }],
    ]);
    const authenticate = harness.rbac.withPermissions(async (input) => staff.get(input.headers['x-actor']) ?? null);
    const routes = [
      defineRoute({
        method: 'GET',
        path: '/api/test/regional',
        stages: STAGES,
        policy: { permission: 'report:read' },
        schema: {
          query: {
            type: 'object',
            additionalProperties: false,
            properties: { region: { type: 'string', minLength: 1, maxLength: 64 } },
          },
        },
        scope: ({ query }) => ({ narrow: { region: query.region } }),
        handler: async () => ({ body: { ok: true } }),
      }),
    ];
    const { layer } = makeLayer(routes, { authorize: harness.rbac.authorize, authenticate });

    assert.equal(
      (await call(layer, 'GET', '/api/test/regional?region=eu-west', { headers: { 'x-actor': 'narrow' } })).status,
      200,
    );
    assert.equal(
      (await call(layer, 'GET', '/api/test/regional?region=ap-south', { headers: { 'x-actor': 'narrow' } })).status,
      403,
    );
    assert.equal((await call(layer, 'GET', '/api/test/regional', { headers: { 'x-actor': 'narrow' } })).status, 403);
    assert.equal((await call(layer, 'GET', '/api/test/regional', { headers: { 'x-actor': 'open' } })).status, 200);
    assert.equal(
      (await call(layer, 'GET', '/api/test/regional?region=ap-south', { headers: { 'x-actor': 'open' } })).status,
      200,
    );
  } finally {
    await harness.close();
  }
});
