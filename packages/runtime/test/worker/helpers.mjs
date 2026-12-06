// @ts-nocheck
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envPrefix, loadConfig } from '../../src/config/index.mjs';
import { createKernel } from '../../src/kernel/assemble.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { createLogger } from '../../src/log/index.mjs';
import { startWorkerInstance } from '../../src/worker/worker.mjs';
import { registerTestCleanup } from '../cutover/helpers.mjs';
import { boot } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { adminSession, bootWithDatabase, freshTarget, skipPg, variable } from '../setup/helpers.mjs';
import { createPhaseTimer } from '../support/conformance-timing.mjs';
import { waitFor as waitForCondition, waitForTicks } from '../support/wait.mjs';

export { adminSession, pluginSource, registerTestCleanup, skipPg, variable, waitForTicks, writePlugin };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAIN = path.join(root, 'src/main.mjs');

export async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on('error', reject);
  });
}

export function installExtraPlugin(imageDir, dataDir, plugin) {
  const written = writePlugin(imageDir, plugin.name, plugin);
  const listPath = path.join(dataDir, 'plugins.json');
  const list = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  list.push({
    name: plugin.name,
    dir: path.join(imageDir, plugin.name),
    enabled: plugin.enabled !== false,
    trust: plugin.trust ?? 'official',
  });
  fs.writeFileSync(listPath, `${JSON.stringify(list, null, 2)}\n`);
  return written;
}

export async function makeCommerceInstance(t, { plugins = [], databaseName, keepDatabase = false } = {}) {
  const timer = createPhaseTimer();
  const h = await timer.time('boot1', () => bootWithDatabase(t, { dbEnabled: false }));
  for (const plugin of plugins) installExtraPlugin(h.imageDir, h.dir, plugin);
  const admin = await timer.time('admin', () => adminSession(h));
  await timer.time('activate', async () => {
    assertOk(await h.call('POST', '/api/plugins/database-postgres/activate', { token: admin.token }));
  });
  const target = await freshTarget(t, databaseName ? { name: databaseName, keep: keepDatabase } : {});
  const body = {
    owner_url: target.connection.owner_url,
    runtime_url: target.connection.runtime_url,
    tls_mode: 'plain-local',
  };
  await timer.time('cutover', async () => {
    assertOk(await h.call('POST', '/api/setup/database/migrate', { token: admin.token, body }), 202);
    const final = await waitForCondition(
      async () => {
        const status = await (await h.call('GET', '/api/setup/database/status', { token: admin.token })).json();
        return status.state === 'done' || status.state === 'failed' ? status : false;
      },
      { timeout: 20_000, interval: 10, description: 'database migrate status' },
    );
    if (final?.state !== 'done') throw new Error(`cutover failed: ${JSON.stringify(final)}`);
  });
  // Mirror image plugins into dataDir/image and point the list at those absolute paths so both
  // in-process tests and a spawned worker (imageDir = <dataDir>/image) accept the entries.
  const imageInData = await timer.time('imageCopy', async () => {
    const dest = path.join(h.dir, 'image');
    fs.cpSync(h.imageDir, dest, { recursive: true });
    const listPath = path.join(h.dir, 'plugins.json');
    const list = JSON.parse(fs.readFileSync(listPath, 'utf8')).map((entry) => ({
      ...entry,
      dir: path.join(dest, path.basename(entry.dir)),
    }));
    fs.writeFileSync(listPath, `${JSON.stringify(list, null, 2)}\n`);
    await h.stop();
    return dest;
  });
  if (keepDatabase) await target.releaseHandle?.().catch(() => {});
  timer.flush();
  return {
    dataDir: h.dir,
    imageDir: imageInData,
    masterKey: h.masterKey,
    connection: target.connection,
    admin: { email: admin.email, password: admin.password },
    env: {
      ...variable('MASTER_KEY', h.masterKey),
      ...variable('DATA_DIR', h.dir),
      ...variable('JOBS', 'worker'),
      ...variable('CACHE_POLL_MS', '100'),
      ...variable('HOST', '127.0.0.1'),
      ...variable('PORT', '0'),
      ...variable('GATE_DRAIN_MS', '500'),
      PG_PLUGIN_BUNDLE: process.env.PG_PLUGIN_BUNDLE ?? '',
    },
    stop: async () => undefined,
  };
}

export async function signInAdmin(h, admin) {
  const signedIn = await h.call('POST', '/api/auth/sign-in', {
    body: { email: admin.email, password: admin.password, mode: 'bearer' },
  });
  if (signedIn.status !== 200) throw new Error(`sign-in failed: ${signedIn.status}`);
  return { ...admin, token: (await signedIn.json()).token };
}

/** Owner-role SQL against the commerce instance (bypasses RLS for assertions). */
export async function ownerQuery(instance, sql, params = [], mode = 'all') {
  const { openSlot } = await import('../database/pg-slot.mjs');
  const slot = await openSlot();
  try {
    return await slot.call('query', {
      connection: instance.connection,
      role: 'owner',
      sql,
      params,
      mode,
    });
  } finally {
    await slot.close().catch(() => undefined);
  }
}

export async function ownerCount(instance, sql, params = []) {
  const result = await ownerQuery(instance, sql, params, 'one');
  return Number(result.rows?.[0]?.n ?? 0);
}

export async function startTestWorker(t, instance, { jobs = 'worker', epochPollMs = 100, env = {} } = {}) {
  const healthPort = await freePort();
  const lines = [];
  const logger = createLogger({
    level: 'info',
    write: (line) => {
      try {
        lines.push(JSON.parse(line));
      } catch {
        lines.push({ text: line });
      }
    },
  });
  const mergedEnv = {
    ...instance.env,
    ...variable('WORKER_HEALTH_PORT', String(healthPort)),
    ...variable('PORT', String(await freePort())),
    ...variable('JOBS', jobs),
    ...variable('CACHE_POLL_MS', '100'),
    ...env,
  };
  const config = loadConfig(mergedEnv);
  const worker = await startWorkerInstance({
    config,
    logger,
    env: mergedEnv,
    epochPollMs,
    makeKernel: (options) =>
      createKernel({
        ...options,
        dataDir: instance.dataDir,
        imageDir: instance.imageDir,
        dormancy: 'off',
        createLoader: (context) =>
          createKernelLoader(context, {
            network: { allowLoopback: true },
            backend: context.backend,
            hostOptions: context.hostOptions,
            scope: context.scope,
          }),
      }),
  });
  registerTestCleanup(t, async () => {
    try {
      worker.requestShutdown();
      await worker.stop();
    } catch {
      /* already stopped or plugin torn down */
    }
  });
  return { worker, healthPort, logger, lines, config, env: mergedEnv };
}

function assertOk(response, status = 200) {
  if (response.status !== status) throw new Error(`expected ${status}, got ${response.status}`);
}

// The runtime refuses unknown prefixed settings, so prefixed variables of the test runner (CI sets test harness knobs
// under the same prefix) must not reach the child; it gets only the settings the test passes.
function inheritedEnv() {
  const prefix = `${envPrefix()}_`;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith(prefix)));
}

export function spawnRuntime(t, command, env) {
  const child = spawn(process.execPath, [MAIN, command], {
    cwd: root,
    env: { ...inheritedEnv(), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = [];
  const push = (buf, stream) => {
    for (const line of String(buf).split(/\r?\n/)) {
      if (!line) continue;
      try {
        lines.push({ stream, ...JSON.parse(line) });
      } catch {
        lines.push({ stream, text: line });
      }
    }
  };
  child.stdout.on('data', (buf) => push(buf, 'stdout'));
  child.stderr.on('data', (buf) => push(buf, 'stderr'));
  t.after(() => {
    if (!child.killed) child.kill('SIGTERM');
  });
  return {
    child,
    lines,
    waitExit: () =>
      new Promise((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
      }),
  };
}

/** Re-export the shared poller; a number second argument remains the timeout. */
export async function waitFor(fn, ms = 10_000) {
  return waitForCondition(fn, typeof ms === 'number' ? { timeout: ms, description: 'condition' } : ms);
}

export async function bootApi(t, { dataDir, imageDir, masterKey, jobs = 'worker' }) {
  return boot(t, {
    dir: dataDir,
    env: {
      ...variable('MASTER_KEY', masterKey),
      ...variable('JOBS', jobs),
      ...variable('CACHE_POLL_MS', '100'),
      ...variable('GATE_DRAIN_MS', '500'),
    },
    imageDir,
    createLoader: (context) =>
      createKernelLoader(context, {
        network: { allowLoopback: true },
        backend: context.backend,
        hostOptions: context.hostOptions,
        scope: context.scope,
      }),
  });
}
