import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { freshTarget, skipPg } from '../setup/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const probe = path.join(root, 'tools/vendor-probe.mjs');
const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

function runProbe(envFile, extraArgs = []) {
  return spawnSync(process.execPath, [probe, '--env-file', envFile, ...extraArgs], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PG_PLUGIN_BUNDLE: BUNDLE },
  });
}

test('missing variables exit 2 and name only the variable names', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-env-'));
  const envFile = path.join(dir, 'probe.env');
  fs.writeFileSync(envFile, 'PROBE_LABEL=local\n');
  const out = runProbe(envFile);
  assert.equal(out.status, 2, out.stdout + out.stderr);
  assert.match(out.stderr + out.stdout, /PROBE_OWNER_URL/);
  assert.match(out.stderr + out.stdout, /PROBE_RUNTIME_URL/);
});

test('env file inside a git tree is refused', () => {
  const envFile = path.join(root, 'probe-should-not-exist.env');
  fs.writeFileSync(
    envFile,
    'PROBE_LABEL=x\nPROBE_OWNER_URL=postgres://u:p@127.0.0.1/db\nPROBE_RUNTIME_URL=postgres://u:p@127.0.0.1/db\n',
  );
  try {
    const result = runProbe(envFile);
    assert.equal(result.status, 2);
    assert.match(result.stderr + result.stdout, /git working tree/);
  } finally {
    fs.rmSync(envFile, { force: true });
  }
});

test('probe passes against the local scratch database', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const target = await freshTarget(t);
  const password = 'sentinel-password-xyz';
  const content = [
    'PROBE_LABEL=local-scratch',
    `PROBE_OWNER_URL=${target.connection.owner_url}`,
    `PROBE_RUNTIME_URL=${target.connection.runtime_url}`,
    'PROBE_TLS_MODE=plain-local',
    `PROBE_FAKE_SECRET=${password}`,
    '',
  ].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-env-'));
  const envFile = path.join(dir, 'probe.env');
  fs.writeFileSync(envFile, content);
  const out = runProbe(envFile);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /result: PASS/);
  assert.equal(out.stdout.includes(password), false);
  assert.equal(out.stderr.includes(password), false);
  assert.equal(out.stdout.includes(target.connection.owner_url), false);
});
