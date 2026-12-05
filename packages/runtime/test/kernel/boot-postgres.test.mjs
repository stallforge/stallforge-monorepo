import assert from 'node:assert/strict';
import test from 'node:test';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, bootWithDatabase, freshTarget, skipPg, variable } from '../setup/helpers.mjs';
import { boot } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('after cutover a fresh boot serves on postgres in the commerce stage', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const h = await bootWithDatabase(t, { dbEnabled: false });
  const admin = await adminSession(h);
  assert.equal((await h.call('POST', '/api/plugins/database-postgres/activate', { token: admin.token })).status, 200);
  const target = await freshTarget(t);
  const body = {
    owner_url: target.connection.owner_url,
    runtime_url: target.connection.runtime_url,
    tls_mode: 'plain-local',
  };
  assert.equal((await h.call('POST', '/api/setup/database/migrate', { token: admin.token, body })).status, 202);
  let final = null;
  for (let i = 0; i < 400; i += 1) {
    final = await (await h.call('GET', '/api/setup/database/status', { token: admin.token })).json();
    if (final.state === 'done' || final.state === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(final?.state, 'done', JSON.stringify(final));
  assert.equal(h.kernel.stage.current(), 'commerce');
  await h.stop();

  const restarted = await boot(t, {
    dir: h.dir,
    env: {
      ...variable('MASTER_KEY', h.masterKey),
      ...variable('GATE_DRAIN_MS', '2000'),
      ...variable('DRAIN_MS', '1000'),
    },
    imageDir: h.imageDir,
    createLoader: (context) =>
      createKernelLoader(context, {
        network: { allowLoopback: true },
        backend: context.backend,
        hostOptions: context.hostOptions,
        scope: context.scope,
      }),
  });
  assert.notEqual(restarted.kernel.degraded, true);
  assert.equal(restarted.kernel.stage.current(), 'commerce');
  assert.equal(restarted.kernel.store.kind, 'postgres');
  assert.equal((await restarted.call('GET', '/health/ready')).status, 200);
  // Release postgres pools before freshTarget's after-hook DROP DATABASE; otherwise
  // FORCE terminates live clients and node:test reports 57P01 after asserts passed.
  await restarted.stop();
});
