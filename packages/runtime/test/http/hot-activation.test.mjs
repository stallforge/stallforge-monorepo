import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { until } from '../plugins/world.mjs';

function bootWithPlugins(t, { image = [], data = [], env = {}, dir = tempDir(t) } = {}) {
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const list = [
    ...image.map((plugin) => {
      writePlugin(imageDir, plugin.name, plugin);
      return {
        name: plugin.name,
        dir: path.join(imageDir, plugin.name),
        enabled: plugin.enabled !== false,
        trust: plugin.trust ?? 'official',
      };
    }),
    ...data.map((plugin) => {
      writePlugin(path.join(dir, 'plugins'), plugin.name, plugin);
      return {
        name: plugin.name,
        dir: plugin.name,
        enabled: plugin.enabled !== false,
        trust: plugin.trust ?? 'reviewed',
      };
    }),
  ];
  fs.writeFileSync(path.join(dir, 'plugins.json'), `${JSON.stringify(list, null, 2)}\n`);
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  return boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey), ...variable('GATE_DRAIN_MS', '2000'), ...env },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  }).then((h) => ({ ...h, masterKey, imageDir }));
}

test('activating an approved disabled plugin swaps the application without a restart', async (t) => {
  let releaseActivate = () => {};
  globalThis.__holdActivate = new Promise((resolve) => {
    releaseActivate = resolve;
  });

  const h = await bootWithPlugins(t, {
    image: [
      {
        name: 'probe',
        enabled: false,
        manifest: {
          type: 'example',
          capabilities: [],
          policies: [{ resource: 'probe', operations: ['read'] }],
          routes: [{ method: 'GET', path: '/hello/:who', handler: 'greet', policy: 'probe:read' }],
        },
        source: pluginSource('probe', { activate: 'await globalThis.__holdActivate;' }),
      },
    ],
    data: [
      {
        name: 'waiting',
        manifest: {
          type: 'example',
          capabilities: [],
          policies: [{ resource: 'waiting', operations: ['read'] }],
        },
        source: pluginSource('waiting'),
      },
    ],
  });

  const beforeLayer = h.kernel.layer;
  const beforePort = h.kernel.address.port;
  const admin = await adminSession(h);

  assert.equal(h.kernel.loader.core.get('probe')?.state, 'deactivated');
  assert.equal((await h.call('GET', '/plugins/probe/hello/world', { token: admin.token })).status, 404);

  const activatePromise = h.call('POST', '/api/plugins/probe/activate', { token: admin.token });
  await until(() => h.kernel.gate.isHeld());

  const refused = await h.call('POST', '/api/auth/sign-in', {
    body: { email: 'nobody@example.test', password: 'x', mode: 'bearer' },
  });
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get('retry-after'), '2');
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error.details.gate, 'closed');
  assert.equal(refusedBody.error.details.reason, 'swap');
  assert.equal((await h.call('GET', '/health/live')).status, 200);

  releaseActivate();
  const activated = await activatePromise;
  assert.equal(activated.status, 200, await activated.clone().text());
  const payload = await activated.json();
  assert.equal(payload.activation, 'swap');
  assert.equal(payload.state, 'active');
  assert.ok(Number.isInteger(payload.generation));

  assert.notEqual(h.kernel.layer, beforeLayer);
  assert.equal(h.kernel.address.port, beforePort);
  const greeted = await h.call('GET', '/plugins/probe/hello/world', { token: admin.token });
  assert.equal(greeted.status, 200);
  assert.equal((await greeted.json()).hello, 'world');

  assert.equal(h.kernel.loader.core.get('waiting')?.state, 'awaiting_approval');
  const layerBeforeRefusal = h.kernel.layer;
  const refusedActivate = await h.call('POST', '/api/plugins/waiting/activate', { token: admin.token });
  assert.equal(refusedActivate.status, 412);
  assert.equal(h.kernel.layer, layerBeforeRefusal);

  delete globalThis.__holdActivate;
});
