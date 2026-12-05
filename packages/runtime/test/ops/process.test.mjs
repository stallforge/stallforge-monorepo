// A real process started through the image entry point: setup token once, first administrator, SIGTERM exits 0,
// restart keeps the data and prints no token.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { envName } from '../../src/config/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const skip = process.platform === 'win32' ? 'not run: signal handling differs on this platform' : false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

function start(env) {
  const child = spawn(process.execPath, [path.join(root, 'src/container.mjs'), 'serve'], {
    env: { PATH: process.env.PATH, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const text = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      try {
        lines.push(JSON.parse(text));
      } catch {
        /* not a log line */
      }
    }
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const exit = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return { child, lines, exit, stderr: () => stderr };
}

async function until(check, what, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

test('real process: token once, administrator, SIGTERM exits 0, restart keeps data and prints no token', {
  skip,
  timeout: 120000,
}, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const port = await freePort();
  const env = { [envName('DATA_DIR')]: dir, [envName('HOST')]: '127.0.0.1', [envName('PORT')]: String(port) };
  const base = `http://127.0.0.1:${port}`;
  const live = async () => {
    try {
      return (await fetch(`${base}/health/live`)).status === 200;
    } catch {
      return false;
    }
  };
  const post = (route, body) =>
    fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const password = `pw-${crypto.randomBytes(12).toString('hex')}`;

  const first = start(env);
  t.after(() => first.child.kill('SIGKILL'));
  const printed = await until(() => first.lines.find((item) => item.msg === 'setup_required'), 'the setup token line');
  assert.equal(first.lines.filter((item) => item.msg === 'setup_required').length, 1);
  assert.equal(printed.setup_url, `http://localhost:${port}/setup`);
  await until(live, 'liveness');
  assert.equal(
    (
      await post('/api/setup/admin', {
        token: printed.setup_token,
        email: 'owner@example.test',
        password,
        display_name: 'Owner',
      })
    ).status,
    201,
  );
  assert.equal(
    (await post('/api/auth/sign-in', { email: 'owner@example.test', password, mode: 'bearer' })).status,
    200,
  );
  const stopped = Date.now();
  first.child.kill('SIGTERM');
  const ended = await first.exit;
  assert.deepEqual([ended.code, ended.signal], [0, null], first.stderr());
  assert.ok(Date.now() - stopped < 25000);
  assert.ok(!JSON.stringify(first.lines).includes(password));

  const second = start(env);
  t.after(() => second.child.kill('SIGKILL'));
  await until(live, 'liveness after restart');
  assert.equal(second.lines.filter((item) => item.msg === 'setup_required').length, 0);
  assert.equal((await fetch(`${base}/setup`)).status, 404);
  assert.equal(
    (await post('/api/auth/sign-in', { email: 'owner@example.test', password, mode: 'bearer' })).status,
    200,
  );
  second.child.kill('SIGTERM');
  assert.deepEqual(Object.values(await second.exit), [0, null]);
});
