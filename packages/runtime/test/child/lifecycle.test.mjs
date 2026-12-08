import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { versionSource, writeVersioned } from '../fixtures/child/versioned.mjs';
import { adminSession, entries } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';
import { bootMixed, until } from '../plugins/world.mjs';
import { assertPidGone, childAvailable } from './helpers.mjs';

async function enableAndActivate(h, admin, name, capabilities) {
  assert.equal(
    (
      await h.call('PUT', '/api/plugins/unreviewed-setting', {
        token: admin.token,
        body: { enabled: true, confirm: true },
      })
    ).status,
    200,
  );
  assert.equal((await h.call('POST', `/api/plugins/${name}/activate`, { token: admin.token })).status, 412);
  assert.equal(
    (
      await h.call('POST', `/api/plugins/${name}/approve`, {
        token: admin.token,
        body: { capabilities },
      })
    ).status,
    200,
  );
  assert.equal((await h.call('POST', `/api/plugins/${name}/activate`, { token: admin.token })).status, 200);
}

test('upgrade swaps only after the new child is ready; loads stay flat', { skip: !childAvailable }, async (t) => {
  const plugin = {
    name: 'ver',
    trust: 'unreviewed',
    manifest: { type: 'example', version: '1.0.0', capabilities: [] },
    source: versionSource(1),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  const core = h.kernel.loader.core;
  await enableAndActivate(h, admin, 'ver', []);
  const before = await core.callHandler('ver', 'pid', null);
  const loadsBefore = core.instances.loads();
  const oldPid = before.pid;

  writeVersioned(path.join(h.dir, 'plugins'), 'ver', 2, { capabilities: [] });
  const nextManifest = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins', 'ver', 'plugin.json'), 'utf8'));
  await h.kernel.store.transaction((tx) =>
    core.registry.recordApproval(tx, {
      manifest: nextManifest,
      approvedBy: 'owner',
      actor: { type: 'staff', id: 'owner' },
    }),
  );
  const result = await h.kernel.loader.upgrade('ver', { actor: { type: 'staff', id: 'owner' } });
  assert.equal(result.state, 'active', result.reason ?? result.message);
  assert.deepEqual(await core.callHandler('ver', 'version', null), { version: 2 });
  const after = await core.callHandler('ver', 'pid', null);
  assert.notEqual(after.pid, oldPid);
  assertPidGone(oldPid);
  assert.equal(core.instances.loads(), loadsBefore);
  assert.equal(h.kernel.loader.restartRecommended(), false);

  for (let i = 0; i < 12; i += 1) {
    writeVersioned(path.join(h.dir, 'plugins'), 'ver', 2, { capabilities: [] });
    await h.kernel.loader.upgrade('ver', { actor: { type: 'staff', id: 'owner' } });
  }
  assert.equal(core.instances.loads(), loadsBefore);
  assert.equal(h.kernel.loader.restartRecommended(), false);
});

test('upgrade refused keeps the old child answering', { skip: !childAvailable }, async (t) => {
  const plugin = {
    name: 'keep',
    trust: 'unreviewed',
    manifest: { type: 'example', version: '1.0.0', capabilities: [] },
    source: versionSource(1),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  const core = h.kernel.loader.core;
  await enableAndActivate(h, admin, 'keep', []);
  const pid = (await core.callHandler('keep', 'pid', null)).pid;

  // Corrupt the next bundle hash so inspect refuses.
  const dir = path.join(h.dir, 'plugins', 'keep');
  writePlugin(path.join(h.dir, 'plugins'), 'keep', {
    manifest: { type: 'example', version: '2.0.0', capabilities: [] },
    source: versionSource(2),
  });
  const regPath = path.join(dir, 'registry-entry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  reg.bundle.sha256 = '0'.repeat(64);
  fs.writeFileSync(regPath, `${JSON.stringify(reg, null, 2)}\n`);

  const kept = await h.kernel.loader.upgrade('keep', { actor: { type: 'staff', id: 'owner' } });
  assert.equal(kept.state, 'kept');
  assert.deepEqual(await core.callHandler('keep', 'version', null), { version: 1 });
  assert.equal((await core.callHandler('keep', 'pid', null)).pid, pid);
});

test('removal and shutdown leave no child process', { skip: !childAvailable }, async (t) => {
  const plugin = {
    name: 'gone',
    trust: 'unreviewed',
    manifest: { type: 'example', version: '1.0.0', capabilities: [] },
    source: versionSource(1),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  await enableAndActivate(h, admin, 'gone', []);
  const pid = h.kernel.loader.children()[0].pid;
  await h.kernel.loader.core.requestDisable('gone', { remove: true, actor: { type: 'staff', id: 'owner' } });
  assertPidGone(pid);
  assert.equal(h.kernel.loader.children().length, 0);

  const again = {
    name: 'gone2',
    trust: 'unreviewed',
    manifest: { type: 'example', version: '1.0.0', capabilities: [] },
    source: versionSource(1),
  };
  const h2 = await bootMixed(t, { data: [again] });
  const admin2 = await adminSession(h2);
  await enableAndActivate(h2, admin2, 'gone2', []);
  const pid2 = h2.kernel.loader.children()[0].pid;
  await h2.stop();
  assertPidGone(pid2);
});

test('setting off stops a running child through the gate', { skip: !childAvailable }, async (t) => {
  const plugin = {
    name: 'off',
    trust: 'unreviewed',
    manifest: { type: 'example', version: '1.0.0', capabilities: [] },
    source: versionSource(1),
  };
  const h = await bootMixed(t, { data: [plugin] });
  const admin = await adminSession(h);
  await enableAndActivate(h, admin, 'off', []);
  const pid = h.kernel.loader.children()[0].pid;
  const off = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: false },
  });
  assert.equal(off.status, 200);
  assert.deepEqual((await off.json()).stopped, ['off']);
  assertPidGone(pid);
});

test('give up through the kernel deactivates with breaker', { skip: !childAvailable }, async (t) => {
  const plugin = {
    name: 'crashy',
    trust: 'unreviewed',
    manifest: { type: 'example', version: '1.0.0', capabilities: [] },
    source: versionSource(1),
  };
  const h = await bootMixed(t, {
    data: [plugin],
    adapter: {
      limits: { timeoutMs: 300, blockMs: 60, disposeMs: 300 },
      childConfig: {
        maxRestarts: 2,
        restartWindowMs: 10_000,
        backoffBaseMs: 20,
        backoffMaxMs: 80,
        callMs: 500,
      },
    },
  });
  const admin = await adminSession(h);
  await enableAndActivate(h, admin, 'crashy', []);
  const core = h.kernel.loader.core;
  for (let i = 0; i < 8; i += 1) {
    await core.callHandler('crashy', 'boom', null).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 80));
    if (core.get('crashy').state !== 'active') break;
  }
  await until(() => core.get('crashy').state !== 'active', 8000);
  assert.ok(['deactivated', 'refused'].includes(core.get('crashy').state));
  const gaveUp = await entries(h.kernel.audit, 'plugin.child_gave_up');
  assert.ok(gaveUp.length >= 1);
  assert.equal(h.kernel.loader.children().length, 0);
});
