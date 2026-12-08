import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError } from '../../src/auth/errors.mjs';
import { createIdentityLinks } from '../../src/auth/identity-links.mjs';
import { LOGIN_PROVIDER_LOCAL_ONLY_SETTING, LOGIN_PROVIDER_SETTING } from '../../src/auth/provider-setting.mjs';
import { bumpAllEpochs, createProviderSwitch } from '../../src/auth/provider-switch.mjs';
import { createAuthService } from '../../src/auth/service.mjs';
import { argon2Available } from '../../src/crypto/password.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { addUser, makeBase } from './helpers.mjs';

const noArgon = argon2Available() ? false : 'not run: crypto.argon2 is not available on this Node';

async function boot({ authorize = async () => true, eligible = ['login-provider-fake'] } = {}) {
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
  const providerSwitch = createProviderSwitch({
    store: base.store,
    settings,
    audit: base.audit,
    identityLinks,
    clock: base.clock.now,
    authorize,
    listEligible: async () => eligible,
  });
  return { ...base, settings, identityLinks, auth, providerSwitch };
}

test('a confirmed swap bumps epochs so a prior session is rejected afterwards', {
  skip: noArgon,
}, async () => {
  const t = await boot();
  try {
    const admin = await addUser({ store: t.store, identities: t.auth.identities }, { email: 'admin@example.invalid' });
    await t.store.transaction(async (tx) => {
      await t.settings.set(tx, {
        ...LOGIN_PROVIDER_LOCAL_ONLY_SETTING,
        value: ['admin@example.invalid'],
        actor: { type: 'system' },
        requestId: 'seed',
      });
    });
    const before = await t.auth.signIn({
      email: admin.identity.email,
      password: admin.password,
      ip: '203.0.113.9',
      requestId: 's1',
    });
    assert.equal((await t.auth.sessions.resolve(before.token))?.identity.id, admin.identity.id);
    const openBefore = Number((await t.store.get(`SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL`)).n);
    assert.ok(openBefore >= 1);
    await t.providerSwitch.applySwitch({
      provider: 'login-provider-fake',
      confirm: true,
      actor: { type: 'staff', id: admin.identity.id },
      requestId: 'swap-1',
    });
    assert.equal(await t.auth.sessions.resolve(before.token), null);
    const openAfter = Number((await t.store.get(`SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL`)).n);
    assert.equal(openAfter, 0);
    assert.equal(await t.settings.get(t.store, { ...LOGIN_PROVIDER_SETTING }), 'login-provider-fake');
  } finally {
    await t.close();
  }
});

test('without confirm the swap changes nothing', async () => {
  const t = await boot();
  try {
    await assert.rejects(
      () => t.providerSwitch.applySwitch({ provider: 'login-provider-fake', confirm: false }),
      (error) => error instanceof AuthError && error.code === 'auth_confirmation_required',
    );
    assert.equal(await t.settings.get(t.store, { ...LOGIN_PROVIDER_SETTING }), undefined);
  } finally {
    await t.close();
  }
});

test('bumpAllEpochs revokes every open session', {
  skip: noArgon,
}, async () => {
  const t = await boot();
  try {
    const user = await addUser({ store: t.store, identities: t.auth.identities });
    const session = await t.auth.signIn({
      email: user.identity.email,
      password: user.password,
      ip: '203.0.113.9',
      requestId: 's2',
    });
    await t.store.transaction((tx) => bumpAllEpochs(tx, { clock: t.clock.now }));
    assert.equal(await t.auth.sessions.resolve(session.token), null);
  } finally {
    await t.close();
  }
});

test('disabling the active provider clears the setting and ends sessions', {
  skip: noArgon,
}, async () => {
  const t = await boot();
  try {
    const user = await addUser({ store: t.store, identities: t.auth.identities });
    await t.store.transaction(async (tx) => {
      await t.settings.set(tx, {
        ...LOGIN_PROVIDER_SETTING,
        value: 'login-provider-fake',
        actor: { type: 'system' },
        requestId: 'seed',
      });
      await t.settings.set(tx, {
        ...LOGIN_PROVIDER_LOCAL_ONLY_SETTING,
        value: [user.identity.email],
        actor: { type: 'system' },
        requestId: 'seed',
      });
    });
    // Sign in via built-in while provider is set requires local-only; use that.
    const session = await t.auth.signIn({
      email: user.identity.email,
      password: user.password,
      ip: '203.0.113.9',
      requestId: 's3',
    });
    // Auth service without loginProviders ignores the setting for path choice; still bump on disable.
    const result = await t.providerSwitch.onProviderDisabled('login-provider-fake', {
      actor: { type: 'system' },
      requestId: 'dis',
    });
    assert.equal(result.cleared, true);
    assert.equal(await t.settings.get(t.store, { ...LOGIN_PROVIDER_SETTING }), '');
    assert.equal(await t.auth.sessions.resolve(session.token), null);
  } finally {
    await t.close();
  }
});
