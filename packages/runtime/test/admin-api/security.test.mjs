import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRoutes as createSecurityRoutes,
  routes as securityRoutes,
} from '../../src/admin-api/security.routes.mjs';
import { createRoutes, routes } from '../../src/admin-api/sessions.routes.mjs';
import { routes as authRoutes } from '../../src/auth/auth.routes.mjs';
import { chainAuthenticators } from '../../src/auth/authenticate.mjs';
import { createAllowlistReader, createIpAllowed, IP_REFUSAL_MESSAGE } from '../../src/auth/ip-allow.mjs';
import { createAuthService } from '../../src/auth/service.mjs';
import { createSettingsRoutes } from '../../src/http/settings.routes.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { addUser, makeBase } from '../auth/helpers.mjs';
import { call, makeLayer } from '../http/helpers.mjs';

async function boot() {
  const base = await makeBase();
  const settings = createSettings({ audit: base.audit, vault: null });
  const ipAllowlist = createAllowlistReader({ store: base.store, settings });
  const auth = createAuthService({
    store: base.store,
    audit: base.audit,
    clock: base.clock.now,
    publicUrl: 'https://shop.example.invalid',
    beforeDisable: async () => {},
    ipAllowed: createIpAllowed(ipAllowlist),
  });
  const seed = { store: base.store, identities: auth.identities };
  const alice = await addUser(seed, { email: 'alice@example.invalid' });
  const admin = await addUser(seed, { email: 'admin@example.invalid' });
  const apiKeyActor = { id: 'key-1', type: 'api-key', grants: ['security:write', 'setting:write', 'actor:write'] };
  const authenticate = chainAuthenticators(async (input) => {
    if (input.headers.authorization === 'Bearer api-key') return apiKeyActor;
    const actor = await auth.authenticate(input);
    if (actor?.id === admin.identity.id) return { ...actor, grants: ['security:write', 'setting:write'] };
    return actor;
  });
  const get = () => ({
    store: base.store,
    audit: base.audit,
    auth,
    settings,
    ipAllowlist,
    vault: { list: async () => [] },
    manifestOf: () => null,
    host: {},
  });
  const { layer } = makeLayer(
    [...authRoutes, ...createRoutes(get), ...createSecurityRoutes(get), ...createSettingsRoutes(get)],
    {
      authenticate,
      services: { auth },
      clientIp: (request) => request.headers.get('x-test-ip') ?? '203.0.113.9',
    },
  );
  const signIn = async (who, headers = {}) => {
    const response = await call(layer, 'POST', '/api/auth/sign-in', {
      body: { email: who.identity.email, password: who.password, mode: 'bearer' },
      headers: { 'x-test-ip': '203.0.113.9', ...headers },
    });
    assert.equal(response.status, 200, response.text);
    return { token: response.json.token, as: { authorization: `Bearer ${response.json.token}` } };
  };
  const asAdmin = async () => {
    const signed = await signIn(admin);
    return signed.as;
  };
  const put = async (as, entries) =>
    call(layer, 'PUT', '/api/security/ip-allowlist', {
      headers: { ...as, 'idempotency-key': `k-${Math.random().toString(36).slice(2)}` },
      body: { entries },
    });
  return { base, auth, layer, alice, admin, signIn, asAdmin, put, settings, ipAllowlist };
}

test('every security route declares security:write', () => {
  assert.deepEqual(
    securityRoutes.map((r) => [r.method, r.path, r.policy.permission]),
    [
      ['GET', '/api/security/ip-allowlist', 'security:write'],
      ['PUT', '/api/security/ip-allowlist', 'security:write'],
    ],
  );
});

test('GET shows no enforcement by default and the caller address', async () => {
  const t = await boot();
  try {
    const as = await t.asAdmin();
    const response = await call(t.layer, 'GET', '/api/security/ip-allowlist', { headers: as });
    assert.deepEqual(response.json, { entries: [], your_address: '203.0.113.9', enforced: false });
  } finally {
    await t.base.close();
  }
});

test('PUT refuses a list without the caller address and names the address', async () => {
  const t = await boot();
  try {
    const as = await t.asAdmin();
    const response = await t.put(as, ['198.51.100.0/24']);
    assert.equal(response.status, 412);
    assert.equal(response.json.error.code, 'precondition_failed');
    assert.match(response.json.error.message, /203\.0\.113\.9/);
    assert.equal((await call(t.layer, 'GET', '/api/security/ip-allowlist', { headers: as })).json.enforced, false);
  } finally {
    await t.base.close();
  }
});

test('PUT saves a list holding the caller, takes effect at once and audits counts only', async () => {
  const t = await boot();
  try {
    const as = await t.asAdmin();
    assert.equal((await t.put(as, ['203.0.113.0/24'])).status, 200);
    const outside = await call(t.layer, 'GET', '/api/security/ip-allowlist', {
      headers: { ...as, 'x-test-ip': '198.51.100.7' },
    });
    assert.equal(outside.status, 403);
    assert.equal(outside.json.error.details.reason, 'ip_not_allowed');
    assert.equal(outside.json.error.message, IP_REFUSAL_MESSAGE);
    const [row] = await t.base.audit.list({ action: 'security.ip_allowlist_changed' });
    assert.deepEqual(row.details, { old_count: 0, new_count: 1 });
    assert.ok(!JSON.stringify(row).includes('203.0.113'));
  } finally {
    await t.base.close();
  }
});

test('an empty list clears enforcement', async () => {
  const t = await boot();
  try {
    const as = await t.asAdmin();
    await t.put(as, ['203.0.113.9']);
    assert.equal((await t.put(as, [])).json.enforced, false);
  } finally {
    await t.base.close();
  }
});

test('sign-in from an outside address answers one body for a known and an unknown email, before any attempt is charged', async () => {
  const t = await boot();
  try {
    const as = await t.asAdmin();
    await t.put(as, ['203.0.113.9']);
    const outside = { 'x-test-ip': '198.51.100.7' };
    const known = await call(t.layer, 'POST', '/api/auth/sign-in', {
      headers: outside,
      body: { email: t.alice.identity.email, password: t.alice.password, mode: 'bearer' },
    });
    const unknown = await call(t.layer, 'POST', '/api/auth/sign-in', {
      headers: outside,
      body: { email: 'nobody@example.invalid', password: 'x'.repeat(12), mode: 'bearer' },
    });
    assert.equal(known.status, 403);
    const strip = (json) => JSON.stringify({ error: { ...json.error, request_id: undefined } });
    assert.equal(strip(known.json), strip(unknown.json));
    const row = await t.base.store.get('SELECT failed_count FROM credentials WHERE identity_id = ?', [
      t.alice.identity.id,
    ]);
    assert.equal(Number(row.failed_count), 0);
  } finally {
    await t.base.close();
  }
});

test('an existing staff session used from an outside address answers 403 on every route; an API-key actor is untouched', async () => {
  const t = await boot();
  try {
    const as = await t.asAdmin();
    await t.put(as, ['203.0.113.9']);
    const staff = await t.signIn(t.alice);
    const sessionsOutside = await call(t.layer, 'GET', '/api/auth/sessions', {
      headers: { ...staff.as, 'x-test-ip': '198.51.100.7' },
    });
    assert.equal(sessionsOutside.status, 403);
    assert.equal(sessionsOutside.json.error.details.reason, 'ip_not_allowed');
    const allowOutside = await call(t.layer, 'GET', '/api/security/ip-allowlist', {
      headers: { ...as, 'x-test-ip': '198.51.100.7' },
    });
    assert.equal(allowOutside.status, 403);
    const keyOk = await call(t.layer, 'GET', '/api/security/ip-allowlist', {
      headers: { authorization: 'Bearer api-key', 'x-test-ip': '198.51.100.7' },
    });
    assert.equal(keyOk.status, 200);
  } finally {
    await t.base.close();
  }
});

test('the generic settings route refuses to write the key', async () => {
  const t = await boot();
  try {
    const as = await t.asAdmin();
    const response = await call(t.layer, 'PUT', '/api/settings/core/security.admin_ip_allowlist', {
      headers: { ...as, 'idempotency-key': 'k-settings-1' },
      body: { value: '203.0.113.9' },
    });
    assert.equal(response.status, 400);
    assert.equal(response.json.error.code, 'bad_input');
    assert.match(response.json.error.message, /not a declared setting/);
  } finally {
    await t.base.close();
  }
});

test('sessions routes stay registered beside security routes', () => {
  assert.ok(routes.some((r) => r.path === '/api/auth/sessions'));
});
