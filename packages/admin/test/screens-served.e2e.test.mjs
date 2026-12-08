import assert from 'node:assert/strict';
import test from 'node:test';
import { newId, nowIso } from '../../runtime/src/store/normalize.mjs';
import { adminSession } from '../../runtime/test/kernel/helpers.mjs';
import { bootMixed } from '../../runtime/test/plugins/world.mjs';

async function withDefaultStore(h) {
  const at = nowIso();
  const tenantId = newId();
  const storeId = newId();
  await h.kernel.store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', 'default', ?)`,
    [tenantId, 'Default', at],
  );
  await h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, 'active', 'default', ?)`,
    [storeId, tenantId, 'Default store', at],
  );
  return { tenantId, storeId };
}

const tree = (extra = []) => ({
  component: 'Page',
  props: { title: 'Orders overview' },
  children: [{ component: 'Section', props: { heading: 'Recent' }, children: extra }],
});
const text = (value) => `${JSON.stringify(value, null, 2)}\n`;
const lineOf = (body, needle) => body.split('\n').findIndex((line) => line.includes(needle)) + 1;

test('an author sees the problem at its line, fixes it, publishes, and restores an older version into the draft', async (t) => {
  const h = await bootMixed(t, {});
  const { token } = await adminSession(h);
  await withDefaultStore(h);

  const created = await h.call('POST', '/api/screens', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { key: 'orders-overview', title: 'Orders overview', tree: tree() },
  });
  assert.equal(created.status, 201);

  const bad = text(tree([{ component: 'Marquee', props: {} }]));
  const checked = await h.call('POST', '/api/screens/validate', {
    token,
    body: { text: bad, locale: 'en' },
  });
  assert.equal(checked.status, 200);
  const checkedBody = await checked.json();
  assert.equal(checkedBody.valid, false);
  assert.equal(checkedBody.problems[0].line, lineOf(bad, 'Marquee'));
  assert.match(
    checkedBody.problems[0].message,
    /not an available component|must be equal to one of the allowed values/i,
  );

  const draft = await (await h.call('GET', '/api/screens/orders-overview', { token })).json();
  const rejected = await h.call('PUT', '/api/screens/orders-overview/draft', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { text: bad, expected_revision: draft.draft_revision },
  });
  assert.equal(rejected.status, 400);

  const good = text(tree([{ component: 'Text', props: { text: 'Hello' } }]));
  const saved = await h.call('PUT', '/api/screens/orders-overview/draft', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { text: good, expected_revision: draft.draft_revision },
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  const first = await h.call('POST', '/api/screens/orders-overview/publish', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { expected_revision: savedBody.draft_revision, note: 'first' },
  });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).version, 1);
  assert.deepEqual(
    (await (await h.call('GET', '/api/screens/orders-overview/published', { token })).json()).tree,
    JSON.parse(good),
  );

  const second = text(tree([{ component: 'Text', props: { text: 'Changed' } }]));
  const saved2 = await h.call('PUT', '/api/screens/orders-overview/draft', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { text: second, expected_revision: savedBody.draft_revision },
  });
  const saved2Body = await saved2.json();
  await h.call('POST', '/api/screens/orders-overview/publish', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { expected_revision: saved2Body.draft_revision },
  });
  const versions = (await (await h.call('GET', '/api/screens/orders-overview/versions', { token })).json()).versions;
  assert.deepEqual(versions.map((v) => v.version).sort(), [1, 2]);

  const restored = await h.call('POST', '/api/screens/orders-overview/restore', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { version: 1 },
  });
  assert.equal(restored.status, 200);
  const after = await (await h.call('GET', '/api/screens/orders-overview', { token })).json();
  assert.deepEqual(after.draft, JSON.parse(good));
  assert.equal((await (await h.call('GET', '/api/screens/orders-overview/published', { token })).json()).version, 2);
});

test('a stale revision answers a conflict that carries the server draft', async (t) => {
  const h = await bootMixed(t, {});
  const { token } = await adminSession(h);
  await withDefaultStore(h);
  await h.call('POST', '/api/screens', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { key: 'conflict-screen', title: 'Conflict', tree: tree() },
  });
  const revision = (await (await h.call('GET', '/api/screens/conflict-screen', { token })).json()).draft_revision;
  assert.equal(
    (
      await h.call('PUT', '/api/screens/conflict-screen/draft', {
        token,
        headers: { 'idempotency-key': crypto.randomUUID() },
        body: { text: text(tree()), expected_revision: revision },
      })
    ).status,
    200,
  );
  const stale = await h.call('PUT', '/api/screens/conflict-screen/draft', {
    token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: { text: text(tree()), expected_revision: revision },
  });
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.equal(typeof body.error.details.server_draft_text, 'string');
});

test('a member with only the read permission cannot write', async (t) => {
  const h = await bootMixed(t, {});
  const { token } = await adminSession(h);
  await withDefaultStore(h);

  const readerRole = await (
    await h.call('POST', '/api/roles', {
      token,
      headers: { 'idempotency-key': crypto.randomUUID() },
      body: { name: 'screen-reader-only', description: 'reads screens', policies: ['screen:read'] },
    })
  ).json();
  const readerUser = await (
    await h.call('POST', '/api/users', {
      token,
      headers: { 'idempotency-key': crypto.randomUUID() },
      body: {
        email: 'screen-reader-only@example.test',
        display_name: 'Screen Reader',
        role_ids: [readerRole.id],
      },
    })
  ).json();
  const readerSignIn = await h.call('POST', '/api/auth/sign-in', {
    body: { email: 'screen-reader-only@example.test', password: readerUser.one_time_password, mode: 'bearer' },
  });
  assert.equal(readerSignIn.status, 200);
  const readerToken = (await readerSignIn.json()).token;

  assert.equal((await h.call('GET', '/api/screens', { token: readerToken })).status, 200);
  assert.equal(
    (
      await h.call('POST', '/api/screens', {
        token: readerToken,
        headers: { 'idempotency-key': crypto.randomUUID() },
        body: { key: 'nope-screen', title: 'No', tree: tree() },
      })
    ).status,
    403,
  );
});
