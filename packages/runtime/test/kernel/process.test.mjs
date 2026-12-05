import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { envName } from '../../src/config/index.mjs';

const entry = fileURLToPath(new URL('../../src/main.mjs', import.meta.url));
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

function launch(args, vars) {
  const child = spawn(process.execPath, [entry, ...args], {
    env: { PATH: process.env.PATH ?? '', ...vars },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = [];
  let buffer = '';
  let errors = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      try {
        lines.push(JSON.parse(line));
      } catch {
        lines.push({ msg: 'unparsed', raw: line });
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const waitFor = async (predicate, limitMs = 20_000) => {
    const end = Date.now() + limitMs;
    for (;;) {
      const hit = lines.find(predicate);
      if (hit) return hit;
      if (Date.now() > end) throw new Error('timed out waiting for a log line');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  return { child, lines, waitFor, exited, errors: () => errors };
}

const dataFolder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('serve: boots, sets up, answers, and exits 0 on SIGTERM', {
  skip: process.platform === 'win32' ? 'SIGTERM handling is checked on Linux; reported as not run here' : false,
}, async (t) => {
  const port = await freePort();
  const run = launch(['serve'], {
    [envName('DATA_DIR')]: dataFolder(t),
    [envName('PORT')]: String(port),
    [envName('HOST')]: '127.0.0.1',
  });
  t.after(() => run.child.kill('SIGKILL'));
  const printed = await run.waitFor((line) => line.msg === 'setup_required');
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(`${base}/health/live`)).status, 200);
  const pw = `pw-${randomBytes(12).toString('hex')}`;
  const made = await fetch(`${base}/api/setup/admin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: printed.setup_token,
      email: 'owner@example.test',
      password: pw,
      display_name: 'Owner',
    }),
  });
  assert.equal(made.status, 201);
  assert.equal((await fetch(`${base}/setup`)).status, 404);
  run.child.kill('SIGTERM');
  const { code } = await run.exited;
  assert.equal(code, 0);
  assert.ok(run.lines.some((line) => line.msg === 'shutdown_started'));
  assert.ok(!JSON.stringify(run.lines.filter((line) => line.msg !== 'setup_required')).includes(printed.setup_token));
  assert.ok(!JSON.stringify(run.lines).includes(pw));
});

test('serve: an invalid setting exits 2, names the variable and prints no setup line', async (t) => {
  const run = launch(['serve'], { [envName('DATA_DIR')]: dataFolder(t), [envName('PORT')]: '70000' });
  const { code } = await run.exited;
  assert.equal(code, 2);
  assert.match(run.errors(), new RegExp(envName('PORT')));
  assert.equal(
    run.lines.some((line) => line.msg === 'setup_required'),
    false,
  );
});

test('an unknown command exits 2 and lists the available ones', async (t) => {
  const run = launch(['nonsense'], { [envName('DATA_DIR')]: dataFolder(t) });
  const { code } = await run.exited;
  assert.equal(code, 2);
  assert.match(run.errors(), /available: .*serve/);
});

test('the process entry cannot switch dormancy off', () => {
  for (const file of ['../../src/main.mjs', '../../src/commands/serve.mjs', '../../src/commands/index.mjs']) {
    assert.ok(!/dormancy/.test(fs.readFileSync(new URL(file, import.meta.url), 'utf8')), file);
  }
});
