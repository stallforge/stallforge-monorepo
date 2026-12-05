import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { prepareCredential } from '../../src/auth/identities.mjs';
import { defineRoute } from '../../src/http/route.mjs';
import { createKernel } from '../../src/kernel/assemble.mjs';
import { bootExitCode, KernelError } from '../../src/kernel/errors.mjs';
import { SETUP_STAGE_PATHS } from '../../src/kernel/stage-routes.mjs';
import { flipBootRecord, prepareSystemStore, readBootRecord } from '../../src/store/index.mjs';
import { adminSession, boot, entries, newPassword, tempDir, variable } from './helpers.mjs';

const quiet = () => {};

test('tracer: a fresh data folder starts in setup, the printed token creates the administrator, setup then answers 404', async (t) => {
  const h = await boot(t);
  const printed = h.lines.filter((line) => line.msg === 'setup_required');
  assert.equal(printed.length, 1);
  assert.equal(printed[0].setup_url, `http://localhost:${h.kernel.address.port}/setup`);
  assert.equal((await h.call('GET', '/health/live')).status, 200);
  assert.equal((await h.call('GET', '/setup')).status, 200);
  assert.equal((await h.call('GET', '/api/auth/session')).status, 404);
  const attempt = (token) =>
    h.call('POST', '/api/setup/admin', {
      body: { token, email: 'owner@example.test', password: newPassword(), display_name: 'Owner' },
    });
  assert.equal((await attempt(`wrong-${'x'.repeat(37)}`)).status, 403);
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/api/auth/session', { token: admin.token })).status, 200);
  assert.equal((await attempt(h.setupToken())).status, 404);
  assert.equal((await h.call('POST', '/api/setup/admin', { body: {} })).status, 404);
  assert.equal((await h.call('GET', '/setup')).status, 404);
  assert.equal(h.kernel.stage.current(), 'system');
  const rest = JSON.stringify(h.lines.filter((line) => line.msg !== 'setup_required'));
  assert.ok(!rest.includes(h.setupToken()) && !rest.includes(admin.password));
  assert.equal((await entries(h.kernel.audit, 'setup.complete')).length, 1);
});

test('restart: no token is printed, setup stays closed and the data persists', async (t) => {
  const dir = tempDir(t);
  const first = await boot(t, { dir });
  const admin = await adminSession(first);
  await first.stop();
  const second = await boot(t, { dir });
  assert.equal(
    second.lines.some((line) => line.msg === 'setup_required'),
    false,
  );
  assert.equal((await second.call('GET', '/setup')).status, 404);
  const signedIn = await second.call('POST', '/api/auth/sign-in', {
    body: { email: admin.email, password: admin.password, mode: 'bearer' },
  });
  assert.equal(signedIn.status, 200);
  assert.equal(Number((await second.kernel.store.get('SELECT COUNT(*) AS n FROM setup_token')).n), 0);
  await second.stop();
});

test('in setup only setup, sign-in, sign-out and health routes answer; the rest wake up with the system stage', async (t) => {
  const h = await boot(t);
  const open = h.kernel.layer
    .routes()
    .filter((r) => r.stages.includes('setup'))
    .map((r) => r.path)
    .sort();
  assert.deepEqual(open, [...SETUP_STAGE_PATHS].sort());
  for (const route of ['/metrics', '/api/auth/session']) assert.equal((await h.call('GET', route)).status, 404, route);
  await adminSession(h);
  assert.equal((await h.call('GET', '/metrics')).status, 401);
});

test('liveness and readiness: details only for a caller with system:read', async (t) => {
  const h = await boot(t);
  const plain = await (await h.call('GET', '/health/ready')).json();
  assert.equal(plain.status, 'ready');
  assert.equal(plain.checks, undefined);
  const admin = await adminSession(h);
  const detailed = await (await h.call('GET', '/health/ready', { token: admin.token })).json();
  assert.deepEqual(detailed.checks.map((c) => c.name).sort(), ['boot-record', 'plugins', 'store', 'write-gate']);
  assert.ok(detailed.checks.every((c) => c.ok === true));
});

test('a refused request by a signed-in actor is audited; an anonymous one writes nothing', async (t) => {
  const h = await boot(t);
  await adminSession(h);
  const pw = newPassword();
  const credential = await prepareCredential(pw);
  await h.kernel.store.transaction((tx) =>
    h.kernel.auth.identities.create(tx, {
      email: 'staff@example.test',
      displayName: 'Staff',
      credential,
      actor: { type: 'system' },
    }),
  );
  const { token } = await (
    await h.call('POST', '/api/auth/sign-in', { body: { email: 'staff@example.test', password: pw, mode: 'bearer' } })
  ).json();
  const before = (await entries(h.kernel.audit, 'access.denied')).length;
  assert.equal((await h.call('GET', '/metrics')).status, 401);
  assert.equal((await entries(h.kernel.audit, 'access.denied')).length, before);
  assert.equal((await h.call('GET', '/metrics', { token })).status, 403);
  assert.equal((await entries(h.kernel.audit, 'access.denied')).length, before + 1);
});

test('metrics: denied by default, a scraper token from the settings opens it, a short token stops the boot', async (t) => {
  const scraper = randomBytes(24).toString('hex');
  const h = await boot(t, { env: variable('METRICS_TOKEN', scraper) });
  await adminSession(h);
  const ok = await h.call('GET', '/metrics', { token: scraper });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /http_requests_total/);
  assert.notEqual((await h.call('GET', '/metrics', { token: 'a'.repeat(48) })).status, 200);
  await assert.rejects(boot(t, { env: variable('METRICS_TOKEN', 'short') }), (error) => bootExitCode(error) === 2);
});

test('master key: generated once with owner-only mode, reused, never logged, and an environment key means no file', async (t) => {
  const dir = tempDir(t);
  const h = await boot(t, { dir });
  const keyFile = path.join(dir, 'master.key');
  const saved = fs.readFileSync(keyFile, 'utf8').trim();
  if (process.platform !== 'win32') assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
  const material = saved.split(':').pop();
  assert.ok(material.length >= 32);
  assert.ok(!JSON.stringify(h.lines).includes(material));
  await h.stop();
  const again = await boot(t, { dir });
  assert.equal(fs.readFileSync(keyFile, 'utf8').trim(), saved);
  await again.stop();
  const supplied = await boot(t, { env: variable('MASTER_KEY', `k1:${randomBytes(32).toString('base64')}`) });
  assert.equal(fs.existsSync(path.join(supplied.dir, 'master.key')), false);
});

test('encrypted rows without any key stop the boot with the configuration exit code', async (t) => {
  const dir = tempDir(t);
  const h = await boot(t, { dir });
  await h.kernel.store.transaction((tx) =>
    h.kernel.vault.put(tx, { owner: 'core', name: 'probe', plaintext: 'value' }),
  );
  await h.stop();
  const keyFile = path.join(dir, 'master.key');
  const saved = fs.readFileSync(keyFile);
  fs.rmSync(keyFile);
  await assert.rejects(
    createKernel({ env: {}, dataDir: dir, port: 0, dormancy: 'off', write: quiet }),
    (error) => /^vault_/.test(error.code) && bootExitCode(error) === 2,
  );
  fs.writeFileSync(keyFile, saved, { mode: 0o600 });
  const back = await boot(t, { dir });
  await back.stop();
});

test('a boot record that is not active stops the boot', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  const record = await readBootRecord(store);
  await store.transaction((tx) => flipBootRecord(tx, { expectedGeneration: record.generation, state: 'retired' }));
  await store.close();
  await assert.rejects(
    createKernel({ env: {}, dataDir: dir, port: 0, write: quiet }),
    (error) =>
      (error.code === 'boot_refused' || /^boot_record/.test(error.code)) && /retired/i.test(String(error.message)),
  );
});

test('headless administrator: created once from the environment without a token, ignored afterwards, one variable alone stops the start', async (t) => {
  const dir = tempDir(t);
  const pw = newPassword();
  const vars = { ...variable('ADMIN_EMAIL', 'admin@example.test'), ...variable('ADMIN_PASSWORD', pw) };
  const first = await boot(t, { dir, env: vars });
  assert.equal(
    first.lines.some((line) => line.msg === 'setup_required'),
    false,
  );
  assert.equal((await first.call('GET', '/setup')).status, 404);
  const signedIn = await first.call('POST', '/api/auth/sign-in', {
    body: { email: 'admin@example.test', password: pw, mode: 'bearer' },
  });
  assert.equal(signedIn.status, 200);
  assert.ok(!JSON.stringify(first.lines).includes(pw));
  await first.stop();
  const second = await boot(t, { dir, env: vars });
  assert.equal(second.lines.filter((line) => line.msg === 'headless_admin_ignored').length, 1);
  assert.equal(Number((await second.kernel.store.get('SELECT COUNT(*) AS n FROM identities')).n), 1);
  await second.stop();
  await assert.rejects(
    boot(t, { env: variable('ADMIN_EMAIL', 'admin@example.test') }),
    (error) => error.code === 'headless_admin_incomplete' && error.exitCode === 2,
  );
});

test('the loader factory gets the kernel context, starts before the server listens and is stopped at shutdown', async (t) => {
  const calls = [];
  let seen;
  const probe = defineRoute({
    method: 'GET',
    path: '/plugins/probe/ping',
    stages: ['setup', 'system'],
    policy: { public: true, reason: 'health: probe route registered by the loader seam test' },
    handler: async () => ({ body: { pong: true } }),
  });
  const createLoader = (context) => {
    seen = context;
    return {
      async start({ stage }) {
        calls.push(`start:${stage}`);
        return { states: [] };
      },
      async stop() {
        calls.push('stop');
      },
      states: () => [{ name: 'probe', state: 'active' }],
      restartRecommended: () => true,
      // Hot activation rebuilds the layer from appRoutes after start; staged registerRoutes is a no-op.
      appRoutes: () => [probe],
    };
  };
  const h = await boot(t, { createLoader, dormancy: 'on' });
  assert.equal(seen.dormancy, 'on');
  assert.deepEqual(calls, ['start:setup']);
  assert.equal((await h.call('GET', '/plugins/probe/ping')).status, 404);
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/plugins/probe/ping')).status, 200);
  const ready = await (await h.call('GET', '/health/ready', { token: admin.token })).json();
  assert.equal(ready.checks.find((c) => c.name === 'plugins').detail.restart_recommended, true);
  await h.stop();
  assert.deepEqual(calls, ['start:setup', 'stop']);
});

test('a loader that is incomplete or aborts is refused and the store is closed again', async (t) => {
  await assert.rejects(
    createKernel({ env: {}, dataDir: tempDir(t), port: 0, write: quiet, createLoader: () => ({}) }),
    TypeError,
  );
  const calls = [];
  const aborting = () => ({
    async start() {
      throw new KernelError('required_setting_missing', 'a required plugin lacks a required setting', 2);
    },
    async stop() {
      calls.push('stop');
    },
    states: () => [],
    restartRecommended: () => false,
  });
  await assert.rejects(boot(t, { createLoader: aborting }), (error) => bootExitCode(error) === 2);
  assert.deepEqual(calls, ['stop']);
});

test('start without listening runs the loader and opens no port', async (t) => {
  const calls = [];
  const createLoader = () => ({
    async start() {
      calls.push('start');
      return { states: [] };
    },
    async stop() {},
    states: () => [],
    restartRecommended: () => false,
  });
  const kernel = await createKernel({
    env: {},
    dataDir: tempDir(t),
    port: 0,
    dormancy: 'off',
    write: quiet,
    createLoader,
  });
  t.after(() => kernel.shutdown('test'));
  await kernel.start({ listen: false });
  assert.deepEqual(calls, ['start']);
  assert.equal(kernel.address, null);
});

test('shutdown closes the listener and the store and reports success', async (t) => {
  const h = await boot(t);
  const outcome = await h.kernel.shutdown('test');
  assert.equal(outcome.ok, true);
  assert.ok(h.lines.some((line) => line.msg === 'shutdown_started'));
  await assert.rejects(h.kernel.store.get('SELECT 1 AS ok'), (error) => error.code === 'store_closed');
  await assert.rejects(fetch(`http://127.0.0.1:${h.kernel.address.port}/health/live`));
});
