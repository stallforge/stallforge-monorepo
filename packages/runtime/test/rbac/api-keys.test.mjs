import assert from 'node:assert/strict';
import test from 'node:test';
import { defineRoute } from '../../src/http/route.mjs';
import { call, makeLayer } from '../http/helpers.mjs';
import { addSuperuser, makeClock, makeRbac, SYSTEM } from './helpers.mjs';

const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const reader = (t) =>
  t.tx((tx) => t.rbac.roles.create(tx, { name: 'reader', policies: ['product:read'], actor: SYSTEM }));
const makeKey = (t, options = {}) =>
  t.tx((tx) => t.rbac.apiKeys.create(tx, { name: 'storefront', actor: SYSTEM, ...options }));

test('a key is shown once, stored hashed, acts as an api-key actor with its own role, and wrong, revoked and expired keys are refused', async () => {
  const clock = makeClock();
  const t = await makeRbac({ clock: clock.date });
  try {
    const role = await reader(t);
    const key = await makeKey(t, { expiresAt: new Date(clock.now() + 3_600_000) });
    assert.match(key.token, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/);
    const secret = key.token.split('.')[1];
    const dump = JSON.stringify([
      await t.store.all('SELECT * FROM api_keys'),
      await t.store.all('SELECT * FROM audit_log'),
      await t.store.all('SELECT * FROM actors'),
    ]);
    assert.ok(!dump.includes(secret) && dump.includes('sha256:'));
    assert.equal(key.prefix, key.id.slice(-8));
    const actor = await t.rbac.authenticateApiKey(bearer(key.token));
    assert.deepEqual([actor.id, actor.type], [key.id, 'api-key']);
    assert.equal(await t.rbac.authorize(actor, 'product:read'), false, 'no role yet');
    await t.tx((tx) => t.rbac.actors.assign(tx, { actorId: key.id, roleId: role.id, actor: SYSTEM }));
    assert.deepEqual(
      [await t.rbac.authorize(actor, 'product:read'), await t.rbac.authorize(actor, 'product:write')],
      [true, false],
    );
    for (const token of [
      `${key.id}.${'x'.repeat(43)}`,
      'no-dot-here-at-all',
      `00000000-0000-4000-8000-000000000000.${secret}`,
      `${key.id}.${secret}.extra`,
    ]) {
      assert.equal(await t.rbac.authenticateApiKey(bearer(token)), null, token);
    }
    clock.advance(3_600_001);
    assert.equal(await t.rbac.authenticateApiKey(bearer(key.token)), null, 'expired');
    const other = await makeKey(t, { name: 'second' });
    assert.ok(await t.rbac.authenticateApiKey(bearer(other.token)));
    assert.equal(await t.tx((tx) => t.rbac.apiKeys.revoke(tx, { id: other.id, actor: SYSTEM })), true);
    assert.equal(await t.rbac.authenticateApiKey(bearer(other.token)), null, 'revoked at once');
    assert.equal(await t.tx((tx) => t.rbac.apiKeys.revoke(tx, { id: other.id })), false);
    assert.equal((await t.rbac.apiKeys.list(t.store)).length, 2);
  } finally {
    await t.close();
  }
});

test("a key's own scope narrows its assignments, and the superuser role can never go to a key", async () => {
  const t = await makeRbac();
  try {
    const role = await reader(t);
    const key = await makeKey(t, { storeId: 'S1' });
    await t.tx((tx) => t.rbac.actors.assign(tx, { actorId: key.id, roleId: role.id, actor: SYSTEM }));
    const actor = await t.rbac.authenticateApiKey(bearer(key.token));
    assert.deepEqual(
      [
        await t.rbac.authorize(actor, 'product:read', { scope: { store_id: 'S1' } }),
        await t.rbac.authorize(actor, 'product:read', { scope: { store_id: 'S2' } }),
        await t.rbac.authorize(actor, 'product:read', {}),
      ],
      [true, false, false],
    );
    await assert.rejects(
      t.tx((tx) => t.rbac.actors.assign(tx, { actorId: key.id, roleId: t.superuserRoleId, actor: SYSTEM })),
      (error) => error.code === 'rbac_invalid',
    );
    await assert.rejects(makeKey(t, { name: '' }), (error) => error.code === 'rbac_invalid');
    await assert.rejects(makeKey(t, { expiresAt: new Date(0) }), (error) => error.code === 'rbac_invalid');
  } finally {
    await t.close();
  }
});

test('rotating a secret key returns a new token and refuses the old value at once', async () => {
  const t = await makeRbac();
  try {
    const key = await makeKey(t, { storeId: 'S1', tenantId: 'T1' });
    assert.ok(await t.rbac.authenticateApiKey(bearer(key.token)));
    const rotated = await t.tx((tx) => t.rbac.apiKeys.rotate(tx, { id: key.id, actor: SYSTEM }));
    assert.equal(rotated.id, key.id);
    assert.notEqual(rotated.token, key.token);
    assert.equal(await t.rbac.authenticateApiKey(bearer(key.token)), null, 'old value refused at once');
    assert.ok(await t.rbac.authenticateApiKey(bearer(rotated.token)));
    await t.tx((tx) => t.rbac.apiKeys.revoke(tx, { id: key.id, actor: SYSTEM }));
    await assert.rejects(
      t.tx((tx) => t.rbac.apiKeys.rotate(tx, { id: key.id, actor: SYSTEM })),
      (error) => error.code === 'rbac_invalid',
    );
  } finally {
    await t.close();
  }
});

test('the last-used time goes through the write buffer, not inline', async () => {
  const t = await makeRbac({ bufferOptions: { intervalMs: 0 } });
  try {
    const key = await makeKey(t);
    await t.rbac.authenticateApiKey(bearer(key.token));
    assert.equal(t.rbac.buffer.stats().pending, 1);
    assert.equal((await t.store.get('SELECT last_used_at FROM api_keys WHERE id = ?', [key.id])).last_used_at, null);
    await t.rbac.buffer.flush();
    assert.notEqual((await t.store.get('SELECT last_used_at FROM api_keys WHERE id = ?', [key.id])).last_used_at, null);
  } finally {
    await t.close();
  }
});

test('through the real route layer: keys and staff are checked, a route without a policy is for superusers only, a revoked grant stops at once', async () => {
  const t = await makeRbac();
  try {
    const role = await reader(t);
    const root = await addSuperuser(t, 'Root');
    const plain = await t.tx((tx) => t.rbac.actors.create(tx, { type: 'staff', displayName: 'Plain', actor: SYSTEM }));
    const staff = new Map([
      ['root', { id: root.id, type: 'staff' }],
      ['plain', { id: plain.id, type: 'staff' }],
    ]);
    const authenticate = t.rbac.withPermissions(
      async (input) => staff.get(input.headers['x-actor']) ?? (await t.rbac.authenticateApiKey(input)),
    );
    const handler = async () => ({ body: { ok: true } });
    const guarded = defineRoute({
      method: 'GET',
      path: '/probe/read',
      stages: ['system'],
      policy: { permission: 'product:read' },
      handler,
    });
    const bare = defineRoute({ method: 'GET', path: '/probe/open', stages: ['system'], handler });
    const { layer } = makeLayer([guarded, bare], { authorize: t.rbac.authorize, authenticate });
    const get = (path, headers = {}) => call(layer, 'GET', path, { headers }).then((r) => r.status);
    assert.equal(await get('/probe/read'), 401);
    const key = await makeKey(t);
    const asKey = { authorization: `Bearer ${key.token}` };
    assert.equal(await get('/probe/read', asKey), 403, 'a key without a role');
    const given = await t.tx((tx) => t.rbac.actors.assign(tx, { actorId: key.id, roleId: role.id, actor: SYSTEM }));
    assert.equal(await get('/probe/read', asKey), 200);
    assert.equal(await get('/probe/read', { authorization: `Bearer ${key.id}.${'y'.repeat(43)}` }), 401);
    assert.equal(await get('/probe/open', asKey), 403, 'no policy: superuser only');
    assert.equal(await get('/probe/open', { 'x-actor': 'root' }), 200);
    assert.equal(await get('/probe/open', { 'x-actor': 'plain' }), 403);
    assert.equal(await get('/probe/read', { 'x-actor': 'plain' }), 403);
    await t.tx((tx) => t.rbac.actors.revokeAssignment(tx, { id: given.id, actor: SYSTEM }));
    assert.equal(await get('/probe/read', asKey), 403, 'the cached grant ended with the revoke');
    await t.tx((tx) => t.rbac.apiKeys.revoke(tx, { id: key.id }));
    assert.equal(await get('/probe/read', asKey), 401);
  } finally {
    await t.close();
  }
});
