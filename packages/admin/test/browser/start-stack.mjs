// Starts a real runtime with the fixture plugins, serves the admin build in the same-origin and cross-origin ways,
// runs the browser specs against it, and maps the outcome to an exit code CI can read.
//   node test/browser/start-stack.mjs [playwright arguments]
// Exit codes: 0 pass, 1 a spec failed, 3 no browser (NOT RUN printed per spec), 2 the stack could not start.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { READER_POLICIES } from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const adminRoot = join(here, '../..');
const runtimeRoot = join(adminRoot, '../runtime');

const FIXTURES = ['admin-plugin', 'settings-form-plugin', 'screens-plugin', 'admin-module-plugin', 'i18n-plugin'];

export const EXIT = Object.freeze({ pass: 0, failed: 1, stack: 2, notRun: 3 });

/** Pure: the exit code for a finished run. `allowNotRun` is the local-developer flag; the caller prints when it applies. */
export function decideExit({ browserFound, playwrightCode, allowNotRun }) {
  if (!browserFound) return allowNotRun ? EXIT.pass : EXIT.notRun;
  return playwrightCode === 0 ? EXIT.pass : EXIT.failed;
}

/** Pure: one `NOT RUN` line per spec file, so a skipped matrix is visible in the log. */
export function notRunLines(files, reason) {
  return files
    .filter((f) => f.endsWith('.spec.ts'))
    .sort()
    .map((f) => `NOT RUN ${f}: ${reason}`);
}

/** Looks for a Chromium without downloading anything. The order matches the build tool's smoke check. */
export async function findChromium(env = process.env) {
  const candidates = [env.PLAYWRIGHT_CHROMIUM_PATH, env.CHROME_PATH].filter(Boolean);
  for (const path of candidates) if (existsSync(path)) return path;
  try {
    // VERIFY: chromium.executablePath() is the documented way to ask where Playwright keeps its own build.
    const { chromium } = await import('playwright');
    const own = chromium.executablePath();
    if (existsSync(own)) return own;
  } catch {
    /* the driver package is not installed, so only the environment paths count */
  }
  const cache = join(env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache/ms-playwright'));
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).filter((d) => d.startsWith('chromium-'))) {
      for (const leaf of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const candidate = join(cache, dir, leaf);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

/** A node:test style context for the runtime's test helpers: it only needs `after`. */
const makeContext = () => {
  const cleanups = [];
  return {
    after: (fn) => cleanups.push(fn),
    run: async () => {
      for (const fn of cleanups.reverse()) await fn();
    },
  };
};

/**
 * Starts the runtime on a random port with a temp data folder. Accounts and passwords are made now and live in memory.
 * `origins` becomes the allowed admin origins; `adminDir` is the built admin the runtime serves for same-origin runs.
 * @returns {Promise<{ apiOrigin: string, owner: {email: string, password: string}, readonly: {email: string, password: string}, stop: () => Promise<void> }>}
 */
export async function startRuntime({ adminDir, origins = [], fixtures }) {
  // VERIFY: these helpers exist today in packages/runtime/test/kernel/helpers.mjs (boot, tempDir, variable, newPassword).
  const helpers = await import(pathToFileURL(join(runtimeRoot, 'test/kernel/helpers.mjs')).href);
  const { makeRegistryFixture, pluginEntry } = await import(
    pathToFileURL(join(runtimeRoot, 'test/registry/fixtures.mjs')).href
  );
  const { DEFAULT_REGISTRY_URL } = await import(
    pathToFileURL(join(adminRoot, '../contracts/src/brand/registry.mjs')).href
  );
  const context = makeContext();
  const imageDir = mkdtempSync(join(tmpdir(), 'admin-browser-image-'));
  const list = [];
  for (const name of fixtures) {
    const from = join(runtimeRoot, 'test/fixtures', name);
    const to = join(imageDir, name);
    cpSync(from, to, { recursive: true });
    list.push({ name, dir: to, enabled: true, trust: 'official' });
  }
  const dataDir = mkdtempSync(join(tmpdir(), 'admin-browser-data-'));
  writeFileSync(join(dataDir, 'plugins.json'), JSON.stringify(list));
  const now = new Date();
  const issued = new Date(now.getTime() - 2 * 86400_000).toISOString();
  const registryFx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    now,
    issued_at: issued,
    expires_at: new Date(now.getTime() + 14 * 86400_000).toISOString(),
    not_before: issued,
    cert_expires_at: new Date(now.getTime() + 90 * 86400_000).toISOString(),
    plugins: [
      pluginEntry({ name: 'browser-dir-a', version: '1.0.0', reviewed: true, summary: 'Reviewed browser fixture' }),
      pluginEntry({ name: 'browser-dir-b', version: '1.0.0', reviewed: false, summary: 'Unreviewed browser fixture' }),
    ],
  });
  const owner = { email: 'owner@example.test', password: helpers.newPassword() };
  const harness = await helpers.boot(context, {
    dir: dataDir,
    imageDir,
    imagePins: null, // VERIFY: the fixture plugins carry no image pin, as in the containment test
    registryFetch: registryFx.fetchBytes,
    registryRootKeys: registryFx.rootKeys,
    env: {
      ...helpers.variable('MASTER_KEY', `ktest:${randomBytes(32).toString('base64')}`),
      ...helpers.variable('ADMIN_DIR', adminDir),
      ...helpers.variable('ADMIN_ORIGINS', origins.join(',')),
      ...helpers.variable('ADMIN_EMAIL', owner.email),
      ...helpers.variable('ADMIN_PASSWORD', owner.password),
    },
  });
  const apiOrigin = `http://127.0.0.1:${harness.kernel.address.port}`;
  const signIn = async (who) => {
    const answer = await harness.call('POST', '/api/auth/sign-in', { body: { ...who, mode: 'bearer' } });
    if (answer.status !== 200) throw new Error(`sign-in for ${who.email} answered ${answer.status}`);
    return (await answer.json()).token;
  };
  // Settings and scoped admin routes need the instance default store.
  const at = '2030-01-01T00:00:00.000Z';
  await harness.kernel.store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', 'default', ?)`,
    ['t-browser', 'Browser', at],
  );
  await harness.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, 'active', 'default', ?)`,
    ['s-browser', 't-browser', 'Browser store', at],
  );
  await harness.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [registryFx.baseUrl]);
  const token = await signIn(owner);
  const refresh = await harness.call('POST', '/api/registries/official/refresh', {
    token,
    headers: { 'idempotency-key': randomBytes(8).toString('hex') },
  });
  if (refresh.status >= 300) {
    const detail = await refresh.text();
    throw new Error(`registry refresh answered ${refresh.status}: ${detail.slice(0, 300)}`);
  }
  const post = async (route, body) => {
    const answer = await harness.call('POST', route, {
      token,
      body,
      headers: { 'idempotency-key': randomBytes(8).toString('hex') },
    });
    if (answer.status >= 300) {
      const detail = await answer.text();
      throw new Error(`${route} answered ${answer.status}: ${detail.slice(0, 300)}`);
    }
    return answer.json();
  };
  // A role with read permissions only, then a staff account holding it.
  // POST /api/roles and POST /api/users answer the role or user object at the top level.
  const role = await post('/api/roles', {
    name: 'browser-read-only',
    description: 'Test role',
    policies: [...READER_POLICIES],
  });
  const made = await post('/api/users', {
    email: 'reader@example.test',
    display_name: 'Reader',
    role_ids: [role.id],
  });
  const readonly = { email: 'reader@example.test', password: made.one_time_password };
  return { apiOrigin, owner, readonly, stop: () => context.run() };
}

/** A free port, found by listening on port 0 and closing. The hosts need their origin before the runtime starts. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Serves the built admin on its own port with the hash policy and a config.json naming the API (the cross-origin mode).
 * VERIFY: tools/static-host.mjs from the build exports `startStaticHost({ distDir, apiBase, port })` resolving to
 * `{ origin, stop }`; this wrapper only adapts the name.
 */
export async function startHost({ distDir, apiBase, port }) {
  const { startStaticHost } = await import(pathToFileURL(join(adminRoot, 'tools/static-host.mjs')).href);
  return startStaticHost({ distDir, apiBase, port });
}

/** A server that answers every request with something that is not this product, for the wrong-server run. */
export function startImpostor() {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    response.end(JSON.stringify({ hello: 'world' }));
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        stop: () => new Promise((done) => server.close(done)),
      }),
    ),
  );
}

async function main(argv) {
  const specs = readdirSync(here);
  const chromium = await findChromium();
  if (chromium === null) {
    for (const line of notRunLines(
      specs,
      'no Chromium found (run the pinned install step, or set PLAYWRIGHT_CHROMIUM_PATH)',
    ))
      console.log(line);
    const allow = process.env.ADMIN_BROWSER_ALLOW_NOT_RUN === '1';
    if (allow) console.log('NOT RUN accepted because ADMIN_BROWSER_ALLOW_NOT_RUN=1; this is not a pass');
    return decideExit({ browserFound: false, playwrightCode: null, allowNotRun: allow });
  }
  const distDir = join(adminRoot, 'dist');
  if (!existsSync(join(distDir, 'index.html'))) {
    console.error(`the admin build is missing at ${distDir}; run the admin build script first`);
    return EXIT.stack;
  }
  const out = process.env.ADMIN_BROWSER_OUT ?? mkdtempSync(join(tmpdir(), 'admin-browser-out-'));
  mkdirSync(out, { recursive: true });
  const running = [];
  let runtime;
  let impostor;
  let connected;
  let blocked;
  let wrong;
  try {
    const [connectedPort, blockedPort, wrongPort] = [await freePort(), await freePort(), await freePort()];
    const connectedOrigin = `http://127.0.0.1:${connectedPort}`;
    runtime = await startRuntime({ adminDir: distDir, origins: [connectedOrigin], fixtures: FIXTURES });
    running.push(runtime);
    impostor = await startImpostor();
    running.push(impostor);
    // Three admin hosts: allowed by the runtime, not listed by the runtime, and pointing at a server that is not ours.
    connected = await startHost({ distDir, apiBase: runtime.apiOrigin, port: connectedPort });
    running.push(connected);
    blocked = await startHost({ distDir, apiBase: runtime.apiOrigin, port: blockedPort });
    running.push(blocked);
    wrong = await startHost({ distDir, apiBase: impostor.origin, port: wrongPort });
    running.push(wrong);
  } catch (error) {
    console.error(`the stack did not start: ${error.message}`);
    await Promise.allSettled(running.map((r) => r.stop()));
    return EXIT.stack;
  }
  const env = {
    ...process.env,
    ADMIN_BROWSER_OUT: out,
    ADMIN_BROWSER_CHROMIUM: chromium,
    ADMIN_SAME_ORIGIN: runtime.apiOrigin,
    ADMIN_CROSS_ORIGIN: connected.origin,
    ADMIN_BLOCKED_ORIGIN: blocked.origin,
    ADMIN_WRONG_SERVER_ORIGIN: wrong.origin,
    ADMIN_API_ORIGIN: runtime.apiOrigin,
    ADMIN_OWNER_EMAIL: runtime.owner.email,
    ADMIN_OWNER_PASSWORD: runtime.owner.password,
    ADMIN_READER_EMAIL: runtime.readonly.email,
    ADMIN_READER_PASSWORD: runtime.readonly.password,
  };
  const code = await new Promise((resolve) => {
    // VERIFY: '@playwright/test/cli' is the package's command line entry; running it through node avoids npx fetching a package.
    const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
    const child = spawn(process.execPath, [cli, 'test', '--config', join(adminRoot, 'playwright.config.ts'), ...argv], {
      stdio: 'inherit',
      env,
    });
    child.on('exit', (status) => resolve(status ?? 1));
  });
  await Promise.allSettled(running.map((r) => r.stop()));
  return decideExit({ browserFound: true, playwrightCode: code, allowNotRun: false });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
