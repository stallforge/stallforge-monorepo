import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoutes, describeDevice } from '../../src/admin-api/sessions.routes.mjs';
import { routes as authRoutes } from '../../src/auth/auth.routes.mjs';
import { createAuthService } from '../../src/auth/service.mjs';
import { SESSION_DEFAULTS } from '../../src/auth/sessions.mjs';
import { addUser, makeBase } from '../auth/helpers.mjs';
import { call, makeLayer } from '../http/helpers.mjs';

const UA = {
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
  chrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
  safariPhone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
};

async function boot() {
  const base = await makeBase();
  const auth = createAuthService({
    store: base.store,
    audit: base.audit,
    clock: base.clock.now,
    publicUrl: 'https://shop.example.invalid',
    beforeDisable: async () => {},
  });
  const seed = { store: base.store, identities: auth.identities };
  const alice = await addUser(seed, { email: 'alice@example.invalid' });
  const bob = await addUser(seed, { email: 'bob@example.invalid' });
  const admin = await addUser(seed, { email: 'admin@example.invalid' });
  const authenticate = async (input) => {
    const actor = await auth.authenticate(input);
    return actor?.id === admin.identity.id ? { ...actor, grants: ['actor:write'] } : actor;
  };
  const { layer } = makeLayer(
    [...authRoutes, ...createRoutes(() => ({ store: base.store, audit: base.audit, auth }))],
    {
      authenticate,
      services: { auth },
      clientIp: (request) => request.headers.get('x-test-ip') ?? '198.51.100.1',
    },
  );
  const signIn = async (who, headers = {}) => {
    const response = await call(layer, 'POST', '/api/auth/sign-in', {
      body: { email: who.identity.email, password: who.password, mode: 'bearer' },
      headers,
    });
    assert.equal(response.status, 200);
    return { token: response.json.token, as: { authorization: `Bearer ${response.json.token}` } };
  };
  return { base, auth, layer, alice, bob, admin, signIn };
}

test('lists only the caller live sessions, newest first, with the current one marked and no secret fields', async () => {
  const t = await boot();
  try {
    const first = await t.signIn(t.alice, { 'user-agent': UA.firefox, 'x-test-ip': '203.0.113.9' });
    t.base.clock.advance(1000);
    const second = await t.signIn(t.alice, { 'user-agent': UA.chrome });
    await t.signIn(t.bob);
    const response = await call(t.layer, 'GET', '/api/auth/sessions', { headers: second.as });
    assert.equal(response.status, 200);
    const { sessions } = response.json;
    assert.deepEqual(
      sessions.map((s) => [s.device, s.current]),
      [
        ['Chrome on Windows', true],
        ['Firefox on Linux', false],
      ],
    );
    assert.equal(sessions[1].address, '203.0.113.9');
    for (const forbidden of ['token_hash', 'token', 'user_agent', UA.firefox]) {
      assert.ok(!response.text.includes(forbidden), forbidden);
    }
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: first.as })).json.sessions.length, 2);
  } finally {
    await t.base.close();
  }
});

test('a session id of another identity answers not_found and stays live', async () => {
  const t = await boot();
  try {
    const alice = await t.signIn(t.alice);
    const bob = await t.signIn(t.bob);
    const bobs = (await call(t.layer, 'GET', '/api/auth/sessions', { headers: bob.as })).json.sessions[0].id;
    const response = await call(t.layer, 'DELETE', `/api/auth/sessions/${bobs}`, { headers: alice.as });
    assert.equal(response.status, 404);
    assert.equal(response.json.error.code, 'not_found');
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: bob.as })).status, 200);
  } finally {
    await t.base.close();
  }
});

test('ending the current session answers 204 and the token stops working', async () => {
  const t = await boot();
  try {
    const only = await t.signIn(t.alice);
    const id = (await call(t.layer, 'GET', '/api/auth/sessions', { headers: only.as })).json.sessions[0].id;
    assert.equal((await call(t.layer, 'DELETE', `/api/auth/sessions/${id}`, { headers: only.as })).status, 204);
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: only.as })).status, 401);
    const rows = await t.base.audit.list({ action: 'auth.session_revoked' });
    assert.equal(rows.length, 1);
  } finally {
    await t.base.close();
  }
});

test('revoke-others ends every session but the current one and returns the count', async () => {
  const t = await boot();
  try {
    const a = await t.signIn(t.alice);
    const b = await t.signIn(t.alice);
    const c = await t.signIn(t.alice);
    const response = await call(t.layer, 'POST', '/api/auth/sessions/revoke-others', {
      headers: { ...c.as, 'idempotency-key': 'k-others-1' },
      body: undefined,
    });
    assert.deepEqual(response.json, { revoked: 2 });
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: a.as })).status, 401);
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: b.as })).status, 401);
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: c.as })).status, 200);
  } finally {
    await t.base.close();
  }
});

test('the administrator route ends all sessions of one user, audits the target and refuses a caller without actor:write', async () => {
  const t = await boot();
  try {
    const victim = await t.signIn(t.bob);
    const admin = await t.signIn(t.admin);
    const alice = await t.signIn(t.alice);
    const path = `/api/users/${t.bob.identity.id}/sessions`;
    assert.equal(
      (await call(t.layer, 'DELETE', path, { headers: { ...alice.as, 'idempotency-key': 'k-1' } })).status,
      403,
    );
    const response = await call(t.layer, 'DELETE', path, { headers: { ...admin.as, 'idempotency-key': 'k-2' } });
    assert.deepEqual(response.json, { revoked: 1 });
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: victim.as })).status, 401);
    const [row] = await t.base.audit.list({ action: 'auth.sessions_revoked_by_admin' });
    assert.equal(row.target, `identity:${t.bob.identity.id}`);
    const missing = await call(t.layer, 'DELETE', '/api/users/nobody/sessions', {
      headers: { ...admin.as, 'idempotency-key': 'k-3' },
    });
    assert.equal(missing.status, 404);
  } finally {
    await t.base.close();
  }
});

test('sessions past the idle limit are not listed', async () => {
  const t = await boot();
  try {
    const stale = await t.signIn(t.alice);
    t.base.clock.advance(SESSION_DEFAULTS.idleMs - 1000);
    const fresh = await t.signIn(t.alice);
    t.base.clock.advance(2000);
    const { sessions } = (await call(t.layer, 'GET', '/api/auth/sessions', { headers: fresh.as })).json;
    assert.equal(sessions.length, 1);
    assert.equal((await call(t.layer, 'GET', '/api/auth/sessions', { headers: stale.as })).status, 401);
  } finally {
    await t.base.close();
  }
});

test('describeDevice names the browser and system, and never echoes the raw agent', () => {
  assert.equal(describeDevice(UA.firefox), 'Firefox on Linux');
  assert.equal(describeDevice(UA.chrome), 'Chrome on Windows');
  assert.equal(describeDevice(UA.edge), 'Edge on Windows');
  assert.equal(describeDevice(UA.safariPhone), 'Safari on iOS');
  assert.equal(describeDevice(UA.chromeAndroid), 'Chrome on Android');
  assert.equal(describeDevice(''), 'Unknown device');
  assert.equal(describeDevice(null), 'Unknown device');
  assert.equal(describeDevice('curl/8.7.1'), 'Unknown device');
  assert.equal(describeDevice('x'.repeat(100_000)), 'Unknown device');
});
