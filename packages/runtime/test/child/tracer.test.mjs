import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createChildSupervisor, sdkDirectory } from '../../src/child/supervisor.mjs';
import { adminSession, entries } from '../kernel/helpers.mjs';
import { pluginSource } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { assertPidGone, childAvailable, fakeLimits } from './helpers.mjs';

const probeFile = fileURLToPath(new URL('../fixtures/child/probe.mjs', import.meta.url));

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };

function tempProbe(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'probe.mjs');
  fs.copyFileSync(probeFile, file);
  return file;
}

function SDK_FILES_REAL() {
  const dir = sdkDirectory();
  return ['facade.mjs', 'transport-loopback.mjs', 'plain.mjs'].map((name) => fs.realpathSync(path.join(dir, name)));
}

const scanSafe = () =>
  [
    'export const handlers = {',
    '  ping: async (input) => ({ pong: input?.n ?? 0 }),',
    "  record: async (input, ctx) => { await ctx.sdk.audit.record({ action: input?.action ?? 'probe_ok', target: input?.target ?? 'probe', details: input?.details ?? null }); return { ok: true }; },",
    '};',
    'export default { async activate() {}, async dispose() {} };',
    '',
  ].join('\n');

test('on Node 26 a child reports ready before activate and denies env, file and network', {
  skip: !childAvailable,
}, async (t) => {
  const bundleFile = tempProbe(t);
  let activated = false;
  const session = createChildSupervisor({
    name: 'probe',
    manifest: { name: 'probe', version: '1.0.0', capabilities: [] },
    bundleFile,
    invoke: async () => null,
    limits: fakeLimits(),
    log: silentLog,
    config: { readyMs: 5000, callMs: 1000 },
  });
  t.after(async () => {
    await session.stop().catch(() => {});
    assertPidGone(session.stats().pid);
  });
  await session.start({ activate: false });
  assert.ok(session.handlerNames().includes('ping'));
  assert.equal(activated, false);
  await session.activate();
  activated = true;

  assert.deepEqual(await session.callHandler('ping', { n: 3 }), { pong: 3 });
  assert.deepEqual(await session.callHandler('envKeys', null), []);
  const fsRead = await session.callHandler('fsRead', { path: '/etc/passwd' });
  assert.equal(fsRead.code, 'ERR_ACCESS_DENIED');
  const net = await session.callHandler('netConnect', null);
  assert.equal(net.code, 'ERR_ACCESS_DENIED');
  const stats = session.stats();
  assert.equal(stats.read_paths.length, 5);
  assert.ok(stats.read_paths.every((file) => fs.existsSync(file)));
  const realSdk = SDK_FILES_REAL();
  for (const file of realSdk) assert.ok(stats.read_paths.includes(file));
});

test('a non-plain handler result is refused', { skip: !childAvailable }, async (t) => {
  const bundleFile = tempProbe(t);
  const session = createChildSupervisor({
    name: 'probe',
    manifest: { name: 'probe', version: '1.0.0', capabilities: [] },
    bundleFile,
    invoke: async () => null,
    limits: fakeLimits(),
    log: silentLog,
  });
  t.after(async () => {
    await session.stop().catch(() => {});
  });
  await session.start({ activate: true });
  await assert.rejects(
    () => session.callHandler('badResult', null),
    (error) => {
      assert.ok(error?.code === 'not_plain' || error?.code === 'handler_failed');
      return true;
    },
  );
});

test('an undeclared SDK call is denied and reported to the host', { skip: !childAvailable }, async (t) => {
  const bundleFile = tempProbe(t);
  const denials = [];
  const session = createChildSupervisor({
    name: 'probe',
    manifest: { name: 'probe', version: '1.0.0', capabilities: [] },
    bundleFile,
    invoke: async () => {
      throw new Error('invoke must not run for an undeclared capability');
    },
    limits: fakeLimits(),
    log: silentLog,
    hooks: { onDenied: (denial) => denials.push(denial) },
  });
  t.after(async () => {
    await session.stop().catch(() => {});
  });
  await session.start({ activate: true });
  await assert.rejects(
    () => session.callHandler('record', { action: 'probe_ok' }),
    (error) => {
      assert.equal(error?.code, 'capability_denied');
      return true;
    },
  );
  assert.ok(denials.some((item) => item.capability === 'audit:write' && item.method === 'audit.record'));
});

test('through the kernel an unreviewed plugin answers from a child and reaches host audit', {
  skip: !childAvailable,
}, async (t) => {
  const plugin = {
    name: 'wild',
    trust: 'unreviewed',
    manifest: { type: 'example', capabilities: ['audit:write'] },
    source: scanSafe(),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  const core = h.kernel.loader.core;

  const enabled = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  assert.equal(enabled.status, 200);

  // First activate loads the manifest and parks on approval (inspect refused before the setting was on).
  const waiting = await h.call('POST', '/api/plugins/wild/activate', { token: admin.token });
  assert.equal(waiting.status, 412);
  assert.equal(core.get('wild').state, 'awaiting_approval');

  const approved = await h.call('POST', '/api/plugins/wild/approve', {
    token: admin.token,
    body: { capabilities: ['audit:write'] },
  });
  assert.equal(approved.status, 200, await approved.text());

  const activated = await h.call('POST', '/api/plugins/wild/activate', { token: admin.token });
  assert.equal(activated.status, 200, await activated.text());
  assert.equal(core.get('wild').state, 'active');

  const children = core.instances.children();
  assert.equal(children.length, 1);
  assert.equal(children[0].name, 'wild');
  assert.ok(children[0].pid);

  assert.deepEqual(await core.callHandler('wild', 'ping', { n: 3 }), { pong: 3 });
  assert.deepEqual(await core.callHandler('wild', 'record', { action: 'probe_ok', target: 'child' }), { ok: true });
  await core.settled();
  const audited = await entries(h.kernel.audit, 'plugin.probe_ok');
  assert.ok(audited.some((entry) => entry.actor?.type === 'plugin' && entry.actor?.id === 'wild'));
});

test('an unreviewed plugin that declares network:fetch_dynamic is refused', { skip: !childAvailable }, async (t) => {
  const plugin = {
    name: 'dyn',
    trust: 'unreviewed',
    manifest: {
      type: 'example',
      capabilities: ['network:fetch', 'network:fetch_dynamic'],
      network: { domains: ['example.test'] },
    },
    source: pluginSource('dyn'),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  const activated = await h.call('POST', '/api/plugins/dyn/activate', { token: admin.token });
  assert.equal(activated.status, 412);
  assert.equal(h.kernel.loader.core.get('dyn').reason, 'unreviewed_capability_refused');
});
