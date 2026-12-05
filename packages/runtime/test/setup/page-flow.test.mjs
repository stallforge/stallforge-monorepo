import assert from 'node:assert/strict';
import test from 'node:test';
import { renderSetupPage } from '../../src/setup/page.mjs';
import { newPassword } from '../kernel/helpers.mjs';
import { adminSession, bootWithDatabase, freshTarget, skipPg } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

function fieldNames(html) {
  return [...html.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]);
}

test('page field names cover the administrator and connection flow', () => {
  const { html } = renderSetupPage({ nonce: 'test-nonce-value', stage: 'setup' });
  const names = new Set(fieldNames(html));
  for (const required of [
    'token',
    'email',
    'password',
    'display_name',
    'owner_url',
    'runtime_url',
    'pooled',
    'tls_mode',
    'ca_pem',
    'acknowledgement',
  ]) {
    assert.equal(names.has(required), true, `missing field ${required}`);
  }
});

test('page flow drives administrator through migrate using page field names', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const { html } = renderSetupPage({ nonce: 'flow-nonce-value', stage: 'setup' });
  const names = new Set(fieldNames(html));
  assert.equal(names.has('token'), true);

  const email = 'page-flow@example.test';
  const password = newPassword();
  const adminBody = {
    token: h.setupToken(),
    email,
    password,
    display_name: 'Page Flow',
  };
  assert.equal(
    Object.keys(adminBody).every((key) => names.has(key)),
    true,
  );
  const made = await h.call('POST', '/api/setup/admin', { body: adminBody });
  assert.equal(made.status, 201, await made.text());

  const signedIn = await h.call('POST', '/api/auth/sign-in', {
    body: { email, password, mode: 'bearer' },
  });
  assert.equal(signedIn.status, 200);
  const token = (await signedIn.json()).token;

  const activate = await h.call('POST', '/api/plugins/database-postgres/activate', { token });
  assert.equal(activate.status, 200, await activate.text());

  const target = await freshTarget(t);
  const connection = {
    owner_url: target.connection.owner_url,
    runtime_url: target.connection.runtime_url,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
  assert.equal(names.has('owner_url') && names.has('runtime_url') && names.has('tls_mode'), true);

  const tested = await h.call('POST', '/api/setup/database/test', { token, body: connection });
  const testedJson = await tested.json();
  assert.equal(tested.status, 200, JSON.stringify(testedJson));
  assert.equal(testedJson.ready_for_migration, true);

  const dry = await h.call('POST', '/api/setup/database/migrate', {
    token,
    body: { ...connection, dry_run: true },
  });
  assert.equal(dry.status, 202, await dry.text());
  for (let i = 0; i < 200; i += 1) {
    const status = await (await h.call('GET', '/api/setup/database/status', { token })).json();
    if (status.state === 'done' || status.state === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const migrate = await h.call('POST', '/api/setup/database/migrate', { token, body: connection });
  assert.equal(migrate.status, 202, await migrate.text());
  let final = null;
  for (let i = 0; i < 400; i += 1) {
    final = await (await h.call('GET', '/api/setup/database/status', { token })).json();
    if (final.state === 'done' || final.state === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(final?.state, 'done', JSON.stringify(final));
  assert.equal(h.kernel.store.kind, 'postgres');
  assert.equal(h.kernel.stage.current(), 'commerce');
});

test('setup token HTML path still creates an administrator', { skip: skipPg || !BUNDLE }, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const page = await h.call('GET', '/setup', { headers: { accept: 'text/html' } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /name="token"/);
  const admin = await adminSession(h);
  assert.ok(admin.token);
});
