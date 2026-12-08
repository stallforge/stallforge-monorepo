import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnreviewedGate } from '../../src/child/gate.mjs';
import { createLoader } from '../../src/loader/index.mjs';
import { routes } from '../../src/plugin-admin/unreviewed.routes.mjs';
import { CHILD_PROCESS_MIN, compareVersions } from '../../src/runtime/node-policy.mjs';
import { adminSession, entries } from '../kernel/helpers.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';
import { bootMixed } from './world.mjs';

const wild = () => ({
  name: 'wild',
  trust: 'unreviewed',
  manifest: { type: 'example', capabilities: [] },
  source: pluginSource('wild'),
});

test('the unreviewed-setting routes declare system:read and plugin:install', () => {
  const policies = Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy]));
  assert.deepEqual(policies, {
    'GET /api/plugins/unreviewed-setting': { permission: 'system:read' },
    'PUT /api/plugins/unreviewed-setting': { permission: 'plugin:install' },
  });
});

test('the setting route reports status, needs confirm to enable, audits, and activation hits child_runner_missing', async (t) => {
  const h = await bootMixed(t, { data: [wild()] });
  const core = h.kernel.loader.core;
  const expectedOff =
    compareVersions(process.versions.node, CHILD_PROCESS_MIN) < 0
      ? 'unreviewed_node_too_old'
      : 'unreviewed_setting_off';
  assert.equal(core.get('wild').state, 'refused');
  assert.equal(core.get('wild').reason, expectedOff);

  // The routes are withheld in setup, so they 404 until an administrator exists.
  assert.equal((await h.call('GET', '/api/plugins/unreviewed-setting')).status, 404);

  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/api/plugins/unreviewed-setting')).status, 401);
  assert.equal((await h.call('PUT', '/api/plugins/unreviewed-setting', { body: { enabled: true } })).status, 401);
  const status = await h.call('GET', '/api/plugins/unreviewed-setting', { token: admin.token });
  assert.equal(status.status, 200);
  const body = await status.json();
  for (const key of [
    'node_version',
    'node_min',
    'node_ok',
    'setting_on',
    'available',
    'reason',
    'installed',
    'running',
  ])
    assert.ok(key in body, key);
  assert.equal(body.setting_on, false);
  assert.deepEqual(body.installed, ['wild']);
  assert.deepEqual(body.running, []);

  const missingConfirm = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true },
  });
  assert.equal(missingConfirm.status, 400);
  assert.equal(
    (await h.call('GET', '/api/plugins/unreviewed-setting', { token: admin.token }).then((r) => r.json())).setting_on,
    false,
  );

  if (compareVersions(process.versions.node, CHILD_PROCESS_MIN) < 0) {
    assert.equal(body.reason, 'node_too_old');
    return;
  }

  const enabled = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  assert.equal(enabled.status, 200);
  const enabledBody = await enabled.json();
  assert.equal(enabledBody.setting_on, true);
  assert.equal(enabledBody.available, true);
  assert.deepEqual(enabledBody.stopped, []);

  const audited = await entries(h.kernel.audit, 'plugin.unreviewed_setting');
  assert.ok(audited.some((entry) => entry.details?.enabled === true));

  // Inspect refuses before the manifest is read, so activation surfaces child_runner_missing without an approval step.
  const activated = await h.call('POST', '/api/plugins/wild/activate', { token: admin.token });
  assert.equal(activated.status, 412);
  const activation = await activated.json();
  assert.equal(activation.details?.reason ?? core.get('wild').reason, 'child_runner_missing');

  const off = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: false },
  });
  assert.equal(off.status, 200);
  assert.equal((await off.json()).setting_on, false);
  assert.ok(
    (await entries(h.kernel.audit, 'plugin.unreviewed_setting')).some((entry) => entry.details?.enabled === false),
  );
});

test('a loader without an unreviewedGate still refuses with trust_unsupported', async () => {
  const parts = await makeParts();
  await parts.install('wild', { entryOver: { trust: 'unreviewed' } });
  const loader = await parts.makeLoader();
  const summary = await loader.loadAll();
  const view = summary.plugins.find((plugin) => plugin.name === 'wild');
  assert.equal(view.state, 'refused');
  assert.equal(view.reason, 'trust_unsupported');
  await parts.close();
});

test('on a simulated Node below the child-process floor the refusal is unreviewed_node_too_old', async () => {
  const parts = await makeParts();
  await parts.install('wild', { entryOver: { trust: 'unreviewed' } });
  const gate = createUnreviewedGate({
    store: parts.store,
    settings: parts.settings,
    version: '24.15.0',
  });
  await parts.store.transaction((tx) => gate.write(tx, { enabled: true, actor: { type: 'system' }, requestId: 'n24' }));
  const loader = createLoader({ ...parts.options(), unreviewedGate: gate });
  parts.loaders.push(loader);
  const summary = await loader.loadAll();
  const view = summary.plugins.find((plugin) => plugin.name === 'wild');
  assert.equal(view.state, 'refused');
  assert.equal(view.reason, 'unreviewed_node_too_old');
  assert.deepEqual(await loader.enforceUnreviewedGate(), []);
  await parts.close();
});
