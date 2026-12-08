import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { updatePluginList } from '../../src/loader/list.mjs';
import { LoaderError } from '../../src/loader/result.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from './world.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function versionSource(version) {
  return [
    'export const handlers = {',
    `  greet: async (request) => ({ status: 200, body: { hello: request.params.who, version: '${version}' } }),`,
    '};',
    'export default {',
    '  async activate() {},',
    '  async dispose() {},',
    '};',
    '',
  ].join('\n');
}

function placeVersion(t, pluginsDir, name, version, manifestExtra = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'activation-replace-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...ROUTED, ...manifestExtra },
    source: versionSource(version),
  });
  const target = path.join(pluginsDir, `${name}-${version}`);
  fs.cpSync(written.dir, target, { recursive: true });
  return target;
}

async function approveAndActivate(h, admin, name, capabilities = []) {
  assert.equal(
    (
      await h.call('POST', `/api/plugins/${name}/approve`, {
        token: admin.token,
        body: { capabilities },
      })
    ).status,
    200,
  );
  const activated = await h.call('POST', `/api/plugins/${name}/activate`, { token: admin.token });
  assert.equal(activated.status, 200, await activated.text());
}

test('activation.replace swaps the answering version in one application swap', async (t) => {
  const name = 'swap-demo';
  const h = await bootMixed(t, {
    data: [
      {
        name,
        trust: 'reviewed',
        manifest: { type: 'example', version: '1.0.0', capabilities: [], ...ROUTED },
        source: versionSource('1.0.0'),
      },
    ],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  const admin = await adminSession(h);
  await approveAndActivate(h, admin, name);

  const before = await h.call('GET', `/plugins/${name}/greet/world`, { token: admin.token });
  assert.equal(before.status, 200);
  assert.equal((await before.json()).version, '1.0.0');

  const folderA = path.join(h.dir, 'plugins', name);
  const writtenDir = placeVersion(t, path.join(h.dir, 'plugins'), name, '2.0.0');
  const nextManifest = JSON.parse(fs.readFileSync(path.join(writtenDir, 'plugin.json'), 'utf8'));
  await h.kernel.store.transaction((tx) =>
    h.kernel.loader.core.registry.recordApproval(tx, {
      manifest: nextManifest,
      approvedBy: 'test',
      actor: { type: 'staff', id: 'owner' },
    }),
  );

  const listPath = path.join(h.dir, 'plugins.json');
  let restored = false;

  await h.kernel.activation.replace(name, {
    actor: { type: 'staff', id: 'owner' },
    switchTo: () => {
      updatePluginList(listPath, name, { dir: `${name}-2.0.0` });
    },
    restore: () => {
      restored = true;
      updatePluginList(listPath, name, { dir: name });
    },
  });

  assert.equal(restored, false);
  const after = await h.call('GET', `/plugins/${name}/greet/world`, { token: admin.token });
  assert.equal(after.status, 200);
  assert.equal((await after.json()).version, '2.0.0');
  assert.ok(fs.existsSync(folderA));
  assert.ok(fs.existsSync(writtenDir));
});

test('activation.replace restores the old version when the new one fails to activate', async (t) => {
  const name = 'swap-fail';
  const h = await bootMixed(t, {
    data: [
      {
        name,
        trust: 'reviewed',
        manifest: { type: 'example', version: '1.0.0', capabilities: [], ...ROUTED },
        source: versionSource('1.0.0'),
      },
    ],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  const admin = await adminSession(h);
  await approveAndActivate(h, admin, name);

  const writtenDir = placeVersion(t, path.join(h.dir, 'plugins'), name, '2.0.0', {
    settings: [{ key: 'api_token', type: 'string', required: true }],
  });
  const nextManifest = JSON.parse(fs.readFileSync(path.join(writtenDir, 'plugin.json'), 'utf8'));
  await h.kernel.store.transaction((tx) =>
    h.kernel.loader.core.registry.recordApproval(tx, {
      manifest: nextManifest,
      approvedBy: 'test',
      actor: { type: 'staff', id: 'owner' },
    }),
  );

  const listPath = path.join(h.dir, 'plugins.json');
  let restored = false;

  await assert.rejects(
    () =>
      h.kernel.activation.replace(name, {
        actor: { type: 'staff', id: 'owner' },
        switchTo: () => {
          updatePluginList(listPath, name, { dir: `${name}-2.0.0` });
        },
        restore: () => {
          restored = true;
          updatePluginList(listPath, name, { dir: name });
        },
      }),
    (error) =>
      error instanceof LoaderError ||
      error?.name === 'SwapError' ||
      error?.code === 'precondition_failed' ||
      error?.code === 'build_failed',
  );

  assert.equal(restored, true);
  const after = await h.call('GET', `/plugins/${name}/greet/world`, { token: admin.token });
  assert.equal(after.status, 200);
  assert.equal((await after.json()).version, '1.0.0');
});
