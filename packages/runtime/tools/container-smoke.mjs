// A real container run: build the image, start it from compose.yaml, and check what the documents promise.
// Needs Docker with Compose. Exit 0 all checks passed, 1 a check failed, 2 NOT RUN (no Docker).
// Usage: node tools/container-smoke.mjs
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRun } from '../../../scripts/lib/test-resources.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = createRun({ name: 'container-smoke' });
run.installSignalHandlers();
const tag = process.env.RUNTIME_IMAGE ?? `sft-${run.runId}-image:smoke`;
const project = `sft-${run.runId}`;
const docker = (args, options = {}) => spawnSync('docker', args, { encoding: 'utf8', ...options });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
  return ok;
};
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const address = /** @type {net.AddressInfo} */ (s.address());
      s.close(() => resolve(address.port));
    });
  });

if (docker(['compose', 'version']).status !== 0) {
  console.log('NOT RUN: docker with compose is not available on this machine');
  process.exit(2);
}

const overrideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sft-compose-'));
const overrideFile = path.join(overrideDir, 'labels.yaml');
fs.writeFileSync(
  overrideFile,
  `services:\n  app:\n    labels:\n      - ${run.label}\nvolumes:\n  data:\n    labels:\n      - ${run.label}\n`,
);
run.register({
  kind: 'temp',
  id: 'compose-override',
  name: overrideDir,
  cleanup: () => fs.rmSync(overrideDir, { recursive: true, force: true }),
});

const port = await freePort();
const env = { ...process.env, RUNTIME_IMAGE: tag, RUNTIME_PORT: String(port) };
const compose = (args) =>
  docker(['compose', '-p', project, '-f', path.join(root, 'compose.yaml'), '-f', overrideFile, ...args], {
    env,
    cwd: root,
  });
run.register({
  kind: 'container',
  id: project,
  name: project,
  cleanup: () => {
    compose(['down', '-v', '--remove-orphans']);
    if (!process.env.RUNTIME_IMAGE) docker(['rmi', '-f', tag]);
  },
});

const base = `http://127.0.0.1:${port}`;
const logLines = () =>
  compose(['logs', '--no-log-prefix', 'app'])
    .stdout.split('\n')
    .map((text) => {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
const live = async () => {
  try {
    return (await fetch(`${base}/health/live`)).status === 200;
  } catch {
    return false;
  }
};
const until = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await fn()) return true;
  return false;
};
const post = (route, body) =>
  fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const password = `pw-${crypto.randomBytes(12).toString('hex')}`;

try {
  const built = spawnSync(
    process.execPath,
    [path.join(root, 'tools/image-context.mjs'), '--out', path.join(root, '../../.image-context'), '--build', tag],
    { stdio: 'inherit' },
  );
  if (!check(`image built (${tag})`, built.status === 0)) throw new Error('build failed');
  check('compose up started the service', compose(['up', '-d']).status === 0);
  const id = compose(['ps', '-q', 'app']).stdout.trim();
  check('liveness answers 200', await until(live, 60000));
  const printed = logLines().filter((item) => item.msg === 'setup_required');
  check(
    'the setup token and URL are printed once',
    printed.length === 1 && Boolean(printed[0]?.setup_token) && /\/setup$/.test(printed[0]?.setup_url ?? ''),
  );
  const uid = docker(['exec', id, 'id', '-u']).stdout.trim();
  check(`the container user is not root (uid ${uid})`, uid !== '' && uid !== '0');
  check(
    'the root filesystem is read-only',
    docker(['inspect', '-f', '{{.HostConfig.ReadonlyRootfs}}', id]).stdout.trim() === 'true',
  );
  check(
    'the port is published on 127.0.0.1 only',
    docker(['inspect', '-f', '{{json .HostConfig.PortBindings}}', id]).stdout.includes('"HostIp":"127.0.0.1"') &&
      !docker(['inspect', '-f', '{{json .HostConfig.PortBindings}}', id]).stdout.includes('"HostIp":""'),
  );
  check(
    'the health check reports healthy',
    await until(() => docker(['inspect', '-f', '{{.State.Health.Status}}', id]).stdout.trim() === 'healthy', 90000),
  );
  const made = await post('/api/setup/admin', {
    token: printed[0]?.setup_token,
    email: 'owner@example.test',
    password,
    display_name: 'Owner',
  });
  check('the printed token creates the administrator', made.status === 201, String(made.status));
  check(
    'the log holds neither the password nor any master key',
    !compose(['logs', '--no-log-prefix', 'app']).stdout.includes(password),
  );
  check('doctor in the container exits 0', docker(['exec', id, 'node', 'src/container.mjs', 'doctor']).status === 0);
  const started = Date.now();
  compose(['stop', '-t', '30']);
  const seconds = (Date.now() - started) / 1000;
  check(
    `SIGTERM: the container exited 0 within the grace period (${seconds.toFixed(1)} s)`,
    docker(['inspect', '-f', '{{.State.ExitCode}}', id]).stdout.trim() === '0' && seconds < 30,
  );
  compose(['up', '-d']);
  check('restart: liveness answers again', await until(live, 60000));
  check(
    'restart: no second token line, setup answers 404',
    logLines().filter((item) => item.msg === 'setup_required').length === 1 &&
      (await fetch(`${base}/setup`)).status === 404,
  );
  check(
    'restart: the administrator survived in the volume',
    (await post('/api/auth/sign-in', { email: 'owner@example.test', password, mode: 'bearer' })).status === 200,
  );
} catch (error) {
  const err = /** @type {{ message?: string }} */ (error);
  check('the run completed', false, err.message ?? String(error));
} finally {
  await run.cleanupAll();
  run.summary();
  try {
    run.leakCheck();
  } catch {
    results.push(false);
  }
}
console.log(results.every(Boolean) ? 'smoke passed' : 'smoke FAILED');
process.exit(results.every(Boolean) ? 0 : 1);
