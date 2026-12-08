import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '../../src/admin-api/screens.routes.mjs';
import { newId, nowIso } from '../../src/store/normalize.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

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

function pageTree(title = 'Orders overview') {
  return {
    component: 'Page',
    props: { title },
    children: [
      {
        component: 'Section',
        props: { heading: 'List' },
        children: [
          {
            component: 'DataTable',
            props: {
              source: { route: 'orders.list' },
              columns: [{ field: 'id', label: 'Id' }],
            },
          },
        ],
      },
    ],
  };
}

function draftText(tree = pageTree()) {
  return `${JSON.stringify(tree, null, 2)}\n`;
}

test('every screen route declares its policy', () => {
  const policies = Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy]));
  assert.deepEqual(policies, {
    'GET /api/screens': { permission: 'screen:read' },
    'POST /api/screens': { permission: 'screen:write' },
    'GET /api/screens/:key': { permission: 'screen:read' },
    'POST /api/screens/validate': { permission: 'screen:write' },
    'PUT /api/screens/:key/draft': { permission: 'screen:write' },
    'POST /api/screens/:key/publish': { permission: 'screen:write' },
    'GET /api/screens/:key/versions': { permission: 'screen:read' },
    'POST /api/screens/:key/restore': { permission: 'screen:write' },
    'GET /api/screens/:key/published': { permission: 'screen:read' },
    'DELETE /api/screens/:key': { permission: 'screen:write' },
  });
});

test('screens can be created, validated, drafted, published, restored and purged', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  await withDefaultStore(h);
  const token = admin.token;

  assert.equal((await h.call('GET', '/api/screens')).status, 401);

  const readerRole = await (
    await h.call('POST', '/api/roles', {
      token,
      headers: { 'idempotency-key': 'screen-role-read' },
      body: { name: 'screen-reader', description: 'reads screens', policies: ['screen:read'] },
    })
  ).json();

  const readerUser = await (
    await h.call('POST', '/api/users', {
      token,
      headers: { 'idempotency-key': 'screen-user-read' },
      body: {
        email: 'screen-reader@example.test',
        display_name: 'Screen Reader',
        role_ids: [readerRole.id],
      },
    })
  ).json();

  const readerSignIn = await h.call('POST', '/api/auth/sign-in', {
    body: { email: 'screen-reader@example.test', password: readerUser.one_time_password, mode: 'bearer' },
  });
  assert.equal(readerSignIn.status, 200);
  const readerToken = (await readerSignIn.json()).token;

  const created = await h.call('POST', '/api/screens', {
    token,
    headers: { 'idempotency-key': 'screen-create-1' },
    body: { key: 'orders-overview', title: 'Orders overview', tree: pageTree() },
  });
  assert.equal(created.status, 201);
  const first = await created.json();
  assert.equal(first.screen.key, 'orders-overview');
  assert.equal(first.screen.draft_revision, 1);
  assert.equal(first.screen.published_version, 0);

  assert.equal(
    (
      await h.call('POST', '/api/screens', {
        token: readerToken,
        headers: { 'idempotency-key': 'screen-create-denied' },
        body: { key: 'denied', title: 'Denied', tree: pageTree() },
      })
    ).status,
    403,
  );

  const listed = await h.call('GET', '/api/screens', { token: readerToken });
  assert.equal(listed.status, 200);
  assert.ok((await listed.json()).screens.some((item) => item.key === 'orders-overview'));

  const invalidDraft = await h.call('PUT', `/api/screens/orders-overview/draft`, {
    token,
    headers: { 'idempotency-key': 'screen-draft-bad' },
    body: { text: draftText({ component: 'Page', props: { title: 'x' }, script: 'alert(1)' }), expected_revision: 1 },
  });
  assert.equal(invalidDraft.status, 400);
  const badBody = await invalidDraft.json();
  assert.ok(Array.isArray(badBody.error.details.problems));
  assert.ok(badBody.error.details.problems.length > 0);

  const saved = await h.call('PUT', `/api/screens/orders-overview/draft`, {
    token,
    headers: { 'idempotency-key': 'screen-draft-1' },
    body: { text: draftText(pageTree('Orders v2')), expected_revision: 1 },
  });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).draft_revision, 2);

  const expectedDraft = draftText(pageTree('Orders v2'));
  const stale = await h.call('PUT', `/api/screens/orders-overview/draft`, {
    token,
    headers: { 'idempotency-key': 'screen-draft-stale' },
    body: { text: draftText(pageTree('stale')), expected_revision: 1 },
  });
  assert.equal(stale.status, 409);
  const conflict = await stale.json();
  assert.equal(conflict.error.details.server_draft_text, expectedDraft);

  const validated = await h.call('POST', '/api/screens/validate', {
    token,
    body: { text: draftText(), locale: 'en' },
  });
  assert.equal(validated.status, 200);
  const validation = await validated.json();
  assert.equal(validation.valid, true);
  assert.ok(validation.outline.some((item) => item.component === 'Page'));

  const published = await h.call('POST', '/api/screens/orders-overview/publish', {
    token,
    headers: { 'idempotency-key': 'screen-publish-1' },
    body: { expected_revision: 2, note: 'first cut' },
  });
  assert.equal(published.status, 200);
  const pub = await published.json();
  assert.equal(pub.version, 1);
  assert.equal(pub.purge_requested, true);

  const purgeRows = await h.kernel.store.all(
    "SELECT name, payload_json FROM event_outbox WHERE name = 'cache.purge_requested'",
  );
  assert.equal(purgeRows.length, 1);
  const payload = JSON.parse(purgeRows[0].payload_json);
  assert.deepEqual(payload.tags.sort(), ['screen:orders-overview', 'screens'].sort());

  const unchanged = await h.call('POST', '/api/screens/orders-overview/publish', {
    token,
    headers: { 'idempotency-key': 'screen-publish-same' },
    body: { expected_revision: 2 },
  });
  assert.equal(unchanged.status, 412);

  const audit = await h.kernel.store.all(
    "SELECT action, details_json FROM audit_log WHERE action = 'screen.published'",
  );
  assert.ok(audit.some((row) => JSON.parse(row.details_json).version === 1));

  await h.call('PUT', `/api/screens/orders-overview/draft`, {
    token,
    headers: { 'idempotency-key': 'screen-draft-2' },
    body: { text: draftText(pageTree('Orders v3')), expected_revision: 2 },
  });
  const second = await h.call('POST', '/api/screens/orders-overview/publish', {
    token,
    headers: { 'idempotency-key': 'screen-publish-2' },
    body: { expected_revision: 3, note: 'second' },
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).version, 2);

  const restored = await h.call('POST', '/api/screens/orders-overview/restore', {
    token,
    headers: { 'idempotency-key': 'screen-restore-1' },
    body: { version: 1 },
  });
  assert.equal(restored.status, 200);
  const restoreBody = await restored.json();
  assert.equal(restoreBody.draft_revision, 4);

  const afterRestore = await (await h.call('GET', '/api/screens/orders-overview', { token })).json();
  assert.equal(afterRestore.screen.published_version, 2);
  assert.equal(afterRestore.draft.props.title, 'Orders v2');

  const publishedView = await h.call('GET', '/api/screens/orders-overview/published', { token: readerToken });
  assert.equal(publishedView.status, 200);
  assert.equal((await publishedView.json()).version, 2);

  const versions = await (await h.call('GET', '/api/screens/orders-overview/versions', { token })).json();
  assert.equal(versions.versions.length, 2);

  const removed = await h.call('DELETE', '/api/screens/orders-overview', {
    token,
    headers: { 'idempotency-key': 'screen-del' },
  });
  assert.equal(removed.status, 204);
  assert.equal((await h.call('GET', '/api/screens/orders-overview', { token })).status, 404);
});
