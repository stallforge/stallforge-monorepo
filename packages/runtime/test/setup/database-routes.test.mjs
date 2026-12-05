import assert from 'node:assert/strict';
import test from 'node:test';
import { adminSession, bootWithDatabase, skipPg } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('database routes refuse callers without system:migrate', { skip: skipPg || !BUNDLE }, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  await adminSession(h);
  const denied = await h.call('POST', '/api/setup/database/test', {
    body: {
      owner_url: 'postgres://owner:x@127.0.0.1:5432/db',
      runtime_url: 'postgres://rt:x@127.0.0.1:5432/db',
      tls_mode: 'plain-local',
    },
  });
  assert.equal(denied.status, 401);
});

test('test route without an active database plugin is precondition_failed', { skip: skipPg || !BUNDLE }, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const admin = await adminSession(h);
  const answer = await h.call('POST', '/api/setup/database/test', {
    token: admin.token,
    body: {
      owner_url: 'postgres://owner:x@127.0.0.1:5432/db',
      runtime_url: 'postgres://rt:x@127.0.0.1:5432/db',
      tls_mode: 'plain-local',
    },
  });
  assert.equal(answer.status, 412);
  const json = await answer.json();
  assert.equal(json.error?.details?.reason ?? json.error?.code, 'no_database_plugin');
});

test('status is readable with system:read after sign-in', { skip: skipPg || !BUNDLE }, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: true });
  const admin = await adminSession(h);
  const status = await h.call('GET', '/api/setup/database/status', { token: admin.token });
  assert.equal(status.status, 200);
  const body = await status.json();
  assert.equal(body.state, 'idle');
});
