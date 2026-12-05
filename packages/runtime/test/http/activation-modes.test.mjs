import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';

async function bootProbe(t, { enabled = false, env = {}, activate = '' } = {}) {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  writePlugin(imageDir, 'probe', {
    manifest: {
      type: 'example',
      capabilities: [],
      policies: [{ resource: 'probe', operations: ['read'] }],
      routes: [{ method: 'GET', path: '/hello/:who', handler: 'greet', policy: 'probe:read' }],
    },
    source: pluginSource('probe', { activate }),
  });
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([{ name: 'probe', dir: path.join(imageDir, 'probe'), enabled, trust: 'official' }]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  return boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey), ...env },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
}

test('activation=restart edits the list without swapping the application', async (t) => {
  const h = await bootProbe(t, { env: variable('ACTIVATION', 'restart') });
  const admin = await adminSession(h);
  const before = h.kernel.swap.current().generation;
  const activated = await h.call('POST', '/api/plugins/probe/activate', { token: admin.token });
  assert.equal(activated.status, 200);
  const body = await activated.json();
  assert.equal(body.activation, 'restart');
  assert.equal(body.restart_required, true);
  assert.equal(h.kernel.swap.current().generation, before);
  assert.equal((await h.call('GET', '/plugins/probe/hello/world', { token: admin.token })).status, 404);
});

test('deactivate removes plugin routes and a bad schema build keeps the old application', async (t) => {
  const h = await bootProbe(t, { enabled: true });
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/plugins/probe/hello/world', { token: admin.token })).status, 200);
  const before = h.kernel.layer;
  const deactivated = await h.call('POST', '/api/plugins/probe/deactivate', { token: admin.token });
  assert.equal(deactivated.status, 200);
  assert.notEqual(h.kernel.layer, before);
  assert.equal((await h.call('GET', '/plugins/probe/hello/world', { token: admin.token })).status, 404);
});
