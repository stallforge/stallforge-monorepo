import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPlugin, unloadPlugin } from '../src/loader.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

const DRIVER_ENTRY = `import net from 'node:net';
export default { async activate() {}, async dispose() {} };
export const handlers = {
  async ping() {
    const url = process.env.EXAMPLE_NOT_SET ?? null;
    return { ok: typeof net.isIP === 'function' && url === null, latency_ms: 0 };
  },
};
`;

const driverDir = () =>
  makePluginDir({
    manifest: baseManifest({ name: 'driver-probe', type: 'database', entry: 'index.mjs' }),
    files: { 'index.mjs': DRIVER_ENTRY },
  });

test('a bundle that imports node:net and reads process.env is refused by the default scan', async () => {
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir: driverDir(), ...fixture });
  assert.equal(loaded.state, 'refused');
  assert.equal(loaded.code, 'precondition_failed');
  assert.ok(
    loaded.errors.some((message) => message.includes('bundle scan') && message.includes('forbidden-import')),
    loaded.errors.join('; '),
  );
  assert.ok(loaded.errors.some((message) => message.includes('process-env')));
});

test('the same folder loads and runs with scanProfile database-driver', async () => {
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir: driverDir(), ...fixture, scanProfile: 'database-driver' });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  assert.deepEqual(await loaded.plugin.module.handlers.ping(), { ok: true, latency_ms: 0 });
  await unloadPlugin(loaded, fixture.host);
});

test('the profile does not lift other refusals: child_process still stops the load', async () => {
  const dir = makePluginDir({
    manifest: baseManifest({ name: 'driver-bad', type: 'database', entry: 'index.mjs' }),
    files: {
      'index.mjs': "import cp from 'node:child_process';\nexport default { async activate() { cp.spawn; } };\n",
    },
  });
  const loaded = await loadPlugin({ dir, ...createFixture(), scanProfile: 'database-driver' });
  assert.equal(loaded.state, 'refused');
  assert.equal(loaded.code, 'precondition_failed');
});

test('an unknown scan profile name is a TypeError', async () => {
  await assert.rejects(() => loadPlugin({ dir: driverDir(), ...createFixture(), scanProfile: 'wide-open' }), TypeError);
});
