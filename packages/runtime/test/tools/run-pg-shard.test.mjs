import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const runner = path.join(root, 'tools/run-pg-shard.mjs');

function writeFixture(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
}

function runShard(args) {
  const results = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-shard-results-'));
  const env = { ...process.env, RUN_PG_SHARD_RESULTS: results };
  for (const key of Object.keys(env)) {
    if (key.startsWith('NODE_TEST')) delete env[key];
  }
  const result = spawnSync(process.execPath, [runner, ...args], {
    cwd: root,
    encoding: 'utf8',
    env,
  });
  return { result, results };
}

test('a file that exceeds the per-file timeout fails with its file name and other files still finish', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-shard-'));
  const hang = writeFixture(
    dir,
    'hang.test.mjs',
    `import test from 'node:test';
test('hangs', async () => { await new Promise(() => {}); });
`,
  );
  const ok = writeFixture(
    dir,
    'ok.test.mjs',
    `import test from 'node:test';
import assert from 'node:assert/strict';
test('ok', () => { assert.equal(1, 1); });
`,
  );
  const summary = path.join(dir, 'summary.md');
  const { result, results } = runShard(['--concurrency', '2', '--timeout-ms', '500', '--summary', summary, hang, ok]);
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /hang\.test\.mjs/);
  const timing = JSON.parse(fs.readFileSync(path.join(results, 'pg-timing.json'), 'utf8'));
  assert.ok(timing.files.some((entry) => entry.file.endsWith('hang.test.mjs')));
  assert.ok(timing.files.some((entry) => entry.file.endsWith('ok.test.mjs')));
  const okEntry = timing.files.find((entry) => entry.file.endsWith('ok.test.mjs'));
  assert.equal(okEntry.code, 0);
});

test('57P01 failures retry once and record a notice; other failures never retry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-shard-'));
  const flakePath = path.join(dir, 'flake-state.json');
  const flake = writeFixture(
    dir,
    'flake.test.mjs',
    `import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const statePath = ${JSON.stringify(flakePath)};
test('flake once', () => {
  let n = 0;
  if (fs.existsSync(statePath)) n = Number(fs.readFileSync(statePath, 'utf8'));
  n += 1;
  fs.writeFileSync(statePath, String(n));
  if (n === 1) {
    const err = new Error('terminating connection due to administrator command');
    err.code = '57P01';
    throw err;
  }
  assert.equal(n, 2);
});
`,
  );
  const plain = writeFixture(
    dir,
    'plain-fail.test.mjs',
    `import test from 'node:test';
import assert from 'node:assert/strict';
test('fails', () => { assert.equal(1, 2); });
`,
  );
  const summary = path.join(dir, 'summary.md');
  const flakeRun = runShard(['--concurrency', '1', '--timeout-ms', '10000', '--summary', summary, flake]);
  assert.equal(flakeRun.result.status, 0, flakeRun.result.stdout + flakeRun.result.stderr);
  assert.match(fs.readFileSync(summary, 'utf8'), /RETRIED known flake/);
  assert.ok(fs.existsSync(path.join(flakeRun.results, 'pg-retries.json')));

  const plainSummary = path.join(dir, 'plain-summary.md');
  const plainRun = runShard(['--concurrency', '1', '--timeout-ms', '10000', '--summary', plainSummary, plain]);
  assert.notEqual(plainRun.result.status, 0);
  assert.equal(fs.existsSync(path.join(plainRun.results, 'pg-retries.json')), false);
});

test('list-pg-tests --shards prints a JSON array including serial', () => {
  const result = spawnSync(process.execPath, ['tools/list-pg-tests.mjs', '--shards'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const shards = JSON.parse(result.stdout);
  assert.ok(Array.isArray(shards));
  assert.ok(shards.includes('serial'));
  assert.ok(shards.length >= 2);
});
