import assert from 'node:assert/strict';
import test from 'node:test';
import { adminSession, bootWithDatabase, freshTarget, skipPg } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('tracer: administrator tests, dry-runs and migrates over a real socket', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const admin = await adminSession(h);
  const activate = await h.call('POST', '/api/plugins/database-postgres/activate', { token: admin.token });
  assert.equal(activate.status, 200, await activate.text());

  const target = await freshTarget(t);
  const body = {
    owner_url: target.connection.owner_url,
    runtime_url: target.connection.runtime_url,
    tls_mode: 'plain-local',
  };

  const tested = await h.call('POST', '/api/setup/database/test', { token: admin.token, body });
  const testedJson = await tested.json();
  assert.equal(tested.status, 200, JSON.stringify(testedJson));
  assert.equal(testedJson.ready_for_migration, true);
  assert.equal(JSON.stringify(testedJson).includes(target.connection.owner_url), false);

  const dry = await h.call('POST', '/api/setup/database/migrate', {
    token: admin.token,
    body: { ...body, dry_run: true },
  });
  assert.equal(dry.status, 202, await dry.text());
  for (let i = 0; i < 200; i += 1) {
    const status = await (await h.call('GET', '/api/setup/database/status', { token: admin.token })).json();
    if (status.state === 'done' || status.state === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(h.kernel.store.kind, 'sqlite');

  const migrate = await h.call('POST', '/api/setup/database/migrate', { token: admin.token, body });
  assert.equal(migrate.status, 202, await migrate.text());
  let final = null;
  for (let i = 0; i < 400; i += 1) {
    final = await (await h.call('GET', '/api/setup/database/status', { token: admin.token })).json();
    if (final.state === 'done' || final.state === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(final?.state, 'done', JSON.stringify(final));
  assert.equal(h.kernel.store.kind, 'postgres');
  assert.equal(h.kernel.stage.current(), 'commerce');
  const ready = await (await h.call('GET', '/health/ready')).json();
  assert.equal(ready.status, 'ready');
});
