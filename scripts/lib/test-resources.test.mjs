import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRun } from './test-resources.mjs';

const helperUrl = new URL('./test-resources.mjs', import.meta.url).href;
const outer = createRun({ name: 'selftest' });
const scratch = join(tmpdir(), `${outer.namePrefix}scratch`);
outer.register({
  kind: 'directory',
  id: scratch,
  name: scratch,
  cleanup: () => rmSync(scratch, { recursive: true, force: true }),
});
mkdirSync(scratch, { recursive: true });
test.after(async () => {
  await outer.cleanupAll();
  outer.summary();
  outer.leakCheck();
});

const fresh = () => createRun({ name: 'case', logRoot: scratch });
const res = (kind, id, cleanup = () => {}) => ({ kind, id, name: id, cleanup });

test('label, names and log path follow the fixed format', () => {
  const run = fresh();
  assert.match(run.runId, /^case-[0-9a-f]{8}$/);
  assert.equal(run.label, `stallforge-test=${run.runId}`);
  assert.equal(run.namePrefix, `sft-${run.runId}-`);
  assert.equal(run.logFile, join(run.logDir, 'run.log'));
  assert.ok(readFileSync(run.logFile, 'utf8').split('\n')[0].includes(run.logFile));
  run.summary();
  assert.ok(readFileSync(run.logFile, 'utf8').trim().split('\n').at(-1).includes(run.logFile));
});

test('cleanup runs in reverse order after a thrown error and is idempotent', async () => {
  const run = fresh();
  const order = [];
  await assert.rejects(async () => {
    try {
      run.register(res('directory', 'a', () => order.push('a')));
      run.register(res('directory', 'b', () => order.push('b')));
      throw new Error('boom');
    } finally {
      await run.cleanupAll();
    }
  }, /boom/);
  await run.cleanupAll();
  assert.deepEqual(order, ['b', 'a']);
  assert.deepEqual(run.summary(), { created: 2, removed: 2, remaining: 0 });
  run.leakCheck();
});

test('a failed cleanup and a forgotten registration both fail the leak check', async () => {
  const run = fresh();
  run.register(
    res('container', 'c1', () => {
      throw new Error('still running');
    }),
  );
  await run.cleanupAll();
  assert.equal(run.summary().remaining, 1);
  assert.throws(() => run.leakCheck(), /leak check failed/);
  const other = fresh();
  other.register(res('directory', 'd1'));
  assert.throws(() => other.leakCheck(), /leak check failed/);
});

test('caps stop a third container and a fifth suite, and the variables change them', () => {
  const run = fresh();
  for (const id of ['x1', 'x2']) run.register(res('container', id));
  assert.throws(() => run.register(res('container', 'x3')), /container cap/);
  for (const id of ['s1', 's2', 's3', 's4']) run.register(res('suite', id));
  assert.throws(() => run.register(res('suite', 's5')), /suite cap/);
  process.env.STALLFORGE_TEST_MAX_CONTAINERS = '1';
  try {
    const small = fresh();
    small.register(res('container', 'y1'));
    assert.throws(() => small.register(res('container', 'y2')), /container cap/);
  } finally {
    delete process.env.STALLFORGE_TEST_MAX_CONTAINERS;
  }
});

test('wait returns the value, times out naming what it waited for, and cleanup still runs', async () => {
  const run = fresh();
  let cleaned = false;
  run.register(
    res('directory', 'w', () => {
      cleaned = true;
    }),
  );
  let n = 0;
  assert.equal(await run.wait('counter', 1000, () => (++n >= 3 ? 'ok' : false)), 'ok');
  try {
    await assert.rejects(
      run.wait('never', 120, () => false),
      /waiting for never/,
    );
  } finally {
    await run.cleanupAll();
  }
  assert.ok(cleaned);
  assert.match(readFileSync(run.logFile, 'utf8'), /timeout waiting for never/);
});

test('SIGINT in a child process runs cleanup and exits non-zero', {
  timeout: 30000,
  skip: process.platform === 'win32' ? 'not run: windows has no POSIX signal delivery' : false,
}, async () => {
  const marker = join(scratch, 'sigint-marker');
  const source = `
    import { writeFileSync } from 'node:fs';
    const { createRun } = await import(${JSON.stringify(helperUrl)});
    const run = createRun({ name: 'child', logRoot: ${JSON.stringify(scratch)} });
    run.installSignalHandlers();
    run.register({ kind: 'directory', id: 'm', name: 'm', cleanup: () => writeFileSync(${JSON.stringify(marker)}, 'cleaned') });
    process.stdout.write('READY\\n');
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const id = `child-${child.pid}`;
  outer.register(res('process', id, () => child.kill('SIGKILL')));
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await outer.wait('child ready', 10000, () => out.includes('READY'));
  child.kill('SIGINT');
  const code = await exited;
  outer.unregister(id);
  assert.notEqual(code, 0);
  assert.ok(existsSync(marker));
});
