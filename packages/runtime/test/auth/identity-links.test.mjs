import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError } from '../../src/auth/errors.mjs';
import { createIdentities } from '../../src/auth/identities.mjs';
import { createIdentityLinks } from '../../src/auth/identity-links.mjs';
import { addUser, makeBase } from './helpers.mjs';

async function boot() {
  const base = await makeBase();
  const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable: async () => {} });
  const links = createIdentityLinks({ clock: base.clock.now });
  return { ...base, identities, links };
}

test('link, find, listFor and unlink round-trip', async () => {
  const t = await boot();
  try {
    const { identity } = await addUser(t, { email: 'linked@example.invalid' });
    const created = await t.store.transaction((tx) =>
      t.links.link(tx, {
        identityId: identity.id,
        provider: 'login-provider-fake',
        subject: 'sub-1',
        emailAtLink: 'linked@example.invalid',
        linkedBy: 'admin',
        audit: t.audit,
        requestId: 'link-1',
      }),
    );
    assert.equal(created.provider, 'login-provider-fake');
    assert.equal((await t.links.find(t.store, { provider: 'login-provider-fake', subject: 'sub-1' })).id, created.id);
    assert.equal((await t.links.listFor(t.store, { identityId: identity.id })).length, 1);
    assert.equal(await t.store.transaction((tx) => t.links.unlink(tx, { id: created.id, audit: t.audit })), true);
    assert.equal(await t.links.find(t.store, { provider: 'login-provider-fake', subject: 'sub-1' }), null);
  } finally {
    await t.close();
  }
});

test('a duplicate provider subject is refused', async () => {
  const t = await boot();
  try {
    const a = await addUser(t, { email: 'a@example.invalid' });
    const b = await addUser(t, { email: 'b@example.invalid' });
    await t.store.transaction((tx) =>
      t.links.link(tx, {
        identityId: a.identity.id,
        provider: 'p',
        subject: 'same',
        linkedBy: 'admin',
      }),
    );
    await assert.rejects(
      () =>
        t.store.transaction((tx) =>
          t.links.link(tx, {
            identityId: b.identity.id,
            provider: 'p',
            subject: 'same',
            linkedBy: 'admin',
          }),
        ),
      (error) => error instanceof AuthError && error.code === 'auth_identity_exists',
    );
  } finally {
    await t.close();
  }
});
