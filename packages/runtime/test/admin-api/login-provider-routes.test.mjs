import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRoutes as createLoginProviderRoutes,
  routes as loginProviderRoutes,
} from '../../src/admin-api/login-provider.routes.mjs';
import { routes as authRoutes } from '../../src/auth/auth.routes.mjs';
import { chainAuthenticators } from '../../src/auth/authenticate.mjs';
import { createIdentityLinks } from '../../src/auth/identity-links.mjs';
import { LOGIN_PROVIDER_LOCAL_ONLY_SETTING } from '../../src/auth/provider-setting.mjs';
import { createProviderSwitch } from '../../src/auth/provider-switch.mjs';
import { createAuthService } from '../../src/auth/service.mjs';
import { argon2Available } from '../../src/crypto/password.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { addUser, makeBase } from '../auth/helpers.mjs';
import { call, makeLayer } from '../http/helpers.mjs';

const noArgon = argon2Available() ? false : 'not run: crypto.argon2 is not available on this Node';

test('every login-provider route declares security:write', () => {
  assert.deepEqual(
    loginProviderRoutes.map((r) => [r.method, r.path, r.policy.permission]),
    [
      ['GET', '/api/auth/login-provider', 'security:write'],
      ['PUT', '/api/auth/login-provider', 'security:write'],
      ['GET', '/api/auth/login-provider/links', 'security:write'],
      ['POST', '/api/auth/login-provider/links', 'security:write'],
      ['DELETE', '/api/auth/login-provider/links/:id', 'security:write'],
    ],
  );
});

async function boot({ authorize = async () => true } = {}) {
  const base = await makeBase();
  const settings = createSettings({ audit: base.audit, vault: null });
  const identityLinks = createIdentityLinks({ clock: base.clock.now });
  const auth = createAuthService({
    store: base.store,
    audit: base.audit,
    clock: base.clock.now,
    publicUrl: 'https://shop.example.invalid',
    beforeDisable: async () => {},
    identityLinks,
    settings,
  });
  const admin = await addUser({ store: base.store, identities: auth.identities }, { email: 'admin@example.invalid' });
  const other = await addUser({ store: base.store, identities: auth.identities }, { email: 'other@example.invalid' });
  const providerSwitch = createProviderSwitch({
    store: base.store,
    settings,
    audit: base.audit,
    identityLinks,
    clock: base.clock.now,
    authorize,
    listEligible: async () => ['login-provider-fake'],
  });
  const apiKeyActor = { id: 'key-1', type: 'api-key', grants: ['security:write'] };
  const authenticate = chainAuthenticators(async (input) => {
    if (input.headers.authorization === 'Bearer api-key') return apiKeyActor;
    const actor = await auth.authenticate(input);
    if (actor?.id === admin.identity.id) return { ...actor, grants: ['security:write'] };
    return actor;
  });
  const get = () => ({
    store: base.store,
    audit: base.audit,
    auth,
    settings,
    identityLinks,
    providerSwitch,
    listEligibleLoginProviders: async () => ['login-provider-fake'],
    rbac: { authorize },
    clock: base.clock.now,
  });
  const { layer } = makeLayer([...authRoutes, ...createLoginProviderRoutes(get)], {
    authenticate,
    services: { auth },
    clientIp: () => '203.0.113.9',
  });
  const signIn = async (who) => {
    const response = await call(layer, 'POST', '/api/auth/sign-in', {
      body: { email: who.identity.email, password: who.password, mode: 'bearer' },
    });
    assert.equal(response.status, 200, response.text);
    return { authorization: `Bearer ${response.json.token}` };
  };
  return { base, auth, settings, identityLinks, providerSwitch, layer, admin, other, signIn };
}

test('PUT without confirm answers confirmation_required', {
  skip: noArgon,
}, async () => {
  const t = await boot();
  try {
    const as = await t.signIn(t.admin);
    const response = await call(t.layer, 'PUT', '/api/auth/login-provider', {
      headers: { ...as, 'idempotency-key': 'k1' },
      body: { provider: 'login-provider-fake', confirm: false },
    });
    assert.equal(response.status, 409, response.text);
    assert.equal(response.json.error.code, 'conflict');
    assert.equal(response.json.error.details.reason, 'confirmation_required');
  } finally {
    await t.base.close();
  }
});

test('PUT is refused with no_local_admin when no break-glass security admin exists', {
  skip: noArgon,
}, async () => {
  const t = await boot({ authorize: async () => false });
  try {
    const as = { authorization: 'Bearer api-key' };
    const response = await call(t.layer, 'PUT', '/api/auth/login-provider', {
      headers: { ...as, 'idempotency-key': 'k2' },
      body: { provider: 'login-provider-fake', confirm: true },
    });
    assert.equal(response.status, 409, response.text);
    assert.equal(response.json.error.details.reason, 'no_local_admin');
  } finally {
    await t.base.close();
  }
});

test('duplicate link answers 409', {
  skip: noArgon,
}, async () => {
  const t = await boot();
  try {
    const as = await t.signIn(t.admin);
    const first = await call(t.layer, 'POST', '/api/auth/login-provider/links', {
      headers: { ...as, 'idempotency-key': 'l1' },
      body: { identity_id: t.admin.identity.id, provider: 'login-provider-fake', subject: 'sub-dup' },
    });
    assert.equal(first.status, 201, first.text);
    const second = await call(t.layer, 'POST', '/api/auth/login-provider/links', {
      headers: { ...as, 'idempotency-key': 'l2' },
      body: { identity_id: t.other.identity.id, provider: 'login-provider-fake', subject: 'sub-dup' },
    });
    assert.equal(second.status, 409, second.text);
  } finally {
    await t.base.close();
  }
});

test('cross-tenant link body is refused', {
  skip: noArgon,
}, async () => {
  const t = await boot();
  try {
    const as = await t.signIn(t.admin);
    const response = await call(t.layer, 'POST', '/api/auth/login-provider/links', {
      headers: { ...as, 'idempotency-key': 'l3' },
      body: {
        identity_id: t.admin.identity.id,
        provider: 'login-provider-fake',
        subject: 'sub-x',
        tenant_id: 'other-tenant',
      },
    });
    assert.equal(response.status, 403, response.text);
    assert.equal(response.json.error.details.reason, 'cross_tenant');
  } finally {
    await t.base.close();
  }
});

test('confirmed swap with a local admin succeeds and lists unlinked members', {
  skip: noArgon,
}, async () => {
  const t = await boot();
  try {
    await t.base.store.transaction(async (tx) => {
      await t.settings.set(tx, {
        ...LOGIN_PROVIDER_LOCAL_ONLY_SETTING,
        value: ['admin@example.invalid'],
        actor: { type: 'system' },
        requestId: 'seed',
      });
    });
    const as = await t.signIn(t.admin);
    const response = await call(t.layer, 'PUT', '/api/auth/login-provider', {
      headers: { ...as, 'idempotency-key': 'k3' },
      body: { provider: 'login-provider-fake', confirm: true },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.changed, true);
    assert.ok(Array.isArray(response.json.cannot_sign_in));
    assert.ok(response.json.cannot_sign_in.some((row) => row.email === 'other@example.invalid'));
  } finally {
    await t.base.close();
  }
});
