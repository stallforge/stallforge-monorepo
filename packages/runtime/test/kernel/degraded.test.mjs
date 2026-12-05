import assert from 'node:assert/strict';
import test from 'node:test';
import { createDegradedKernel } from '../../src/kernel/degraded.mjs';
import { resolveKeyring } from '../../src/secrets/keyring.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { createAnchorStore } from '../../src/store/retired-store.mjs';
import { tempDir } from './helpers.mjs';

test('degraded mode serves live, not-ready and status only', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  const anchor = createAnchorStore(store);
  const keyring = await resolveKeyring({
    masterKey: `ktest:${Buffer.alloc(32).toString('base64')}`,
    masterKeyPrevious: null,
    dataDir: dir,
    firstInstall: true,
  });
  const lines = [];
  const kernel = createDegradedKernel({
    host: '127.0.0.1',
    port: 0,
    logger: {
      warn: (_msg, fields) => lines.push(fields),
      error: () => undefined,
      info: () => undefined,
    },
    anchor,
    keyring,
    imageDir: null,
  });
  assert.equal(kernel.degraded, true);
  const started = kernel.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(kernel.address?.port);
  const base = `http://127.0.0.1:${kernel.address.port}`;
  assert.equal((await fetch(`${base}/health/live`)).status, 200);
  assert.equal((await fetch(`${base}/health/ready`)).status, 503);
  const status = await (await fetch(`${base}/api/setup/database/status`)).json();
  assert.equal(status.mode, 'degraded');
  assert.equal((await fetch(`${base}/api/auth/sign-in`)).status, 404);
  assert.ok(lines.some((line) => typeof line?.recovery_token === 'string'));
  await kernel.shutdown('test');
  // Prevent unhandled rejection from recovered never resolving in this unit test.
  kernel.recovered.catch(() => undefined);
  await Promise.race([started, Promise.resolve()]);
});
