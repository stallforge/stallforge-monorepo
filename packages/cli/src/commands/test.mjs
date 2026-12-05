import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runSlotSuite } from '#sdk/slot-suites';
import { buildBundle } from '../lib/build.mjs';
import { BUNDLE_FILES, manifestText } from '../lib/bundle.mjs';
import { readManifest } from '../lib/inspect.mjs';

// The author's own tests run in a child process with the plain Node test runner: no mocks, no extra framework.
// NODE_TEST_CONTEXT is removed so a run started from inside another test run reports on its own.
function runUnitTests(dir, ctx) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--test', 'test/**/*.test.*'], {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => {
      if (stdout) ctx.out(stdout.trimEnd());
      if (stderr) ctx.err(stderr.trimEnd());
      resolve(code ?? 1);
    });
  });
}

export async function test(argv, ctx) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true, options: {} });
  const dir = path.resolve(ctx.cwd, positionals[0] ?? '.');
  const read = readManifest(dir);
  for (const error of read.errors) ctx.err(`error: ${error}`);
  if (!read.manifest) return 1;
  let code = read.errors.length > 0 ? 1 : 0;

  if (fs.existsSync(path.join(dir, 'test'))) {
    if ((await runUnitTests(dir, ctx)) !== 0) {
      ctx.err(`error: ${read.name}: the unit tests failed`);
      code = 1;
    }
  } else {
    ctx.out(`${read.name}: no test folder, unit tests not run`);
  }

  const claims = read.manifest.slots;
  if (claims.length === 0) {
    ctx.out(`${read.name}: no slot claimed, slot suite not run`);
    return code;
  }
  if (read.manifest.entry === undefined) return 1;
  // The suite runs against the built bundle in the shipped layout, so what passes is what ships.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-'));
  try {
    fs.writeFileSync(path.join(work, BUNDLE_FILES.bundle), await buildBundle(dir, read.manifest.entry));
    fs.writeFileSync(path.join(work, BUNDLE_FILES.manifest), manifestText(read.raw));
    for (const claim of claims) {
      const result = await runSlotSuite(claim.slot, work);
      const passed = result.results.filter((item) => item.status === 'pass').length;
      for (const item of result.results.filter((entry) => entry.status !== 'pass')) {
        ctx.err(`error: ${read.name}: slot ${claim.slot}: ${item.part}/${item.id} ${item.status}: ${item.message}`);
      }
      ctx.out(`${read.name}: slot ${claim.slot}: ${passed} of ${result.results.length} checks passed`);
      if (!result.ok) code = 1;
    }
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    ctx.err(`error: ${read.name}: build failed: ${String(err?.message ?? error).split('\n')[0]}`);
    code = 1;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return code;
}
