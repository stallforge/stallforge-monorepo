import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureComposeSecrets } from '../../tools/compose-secrets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const compose = path.join(root, 'compose.yaml');
const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');

test('default compose config lists only the app service', () => {
  const result = spawnSync('docker', ['compose', '-f', compose, 'config', '--services'], {
    encoding: 'utf8',
    cwd: root,
  });
  assert.equal(result.status, 0, result.stderr);
  const services = result.stdout.trim().split(/\s+/).filter(Boolean).sort();
  assert.deepEqual(services, ['app']);
});

test('postgres profile renders postgres with a health check', () => {
  const result = spawnSync('docker', ['compose', '-f', compose, '--profile', 'postgres', 'config'], {
    encoding: 'utf8',
    cwd: root,
    env: {
      ...process.env,
      COMPOSE_SECRETS_DIR: path.join(root, '.secrets'),
    },
  });
  if (result.status !== 0 && /secret|no such file/i.test(result.stderr)) {
    const dir = path.join(os.tmpdir(), `compose-secrets-${process.pid}`);
    ensureComposeSecrets({ dir });
    const retry = spawnSync('docker', ['compose', '-f', compose, '--profile', 'postgres', 'config'], {
      encoding: 'utf8',
      cwd: root,
      env: { ...process.env, COMPOSE_SECRETS_DIR: dir },
    });
    assert.equal(retry.status, 0, retry.stderr);
    assert.match(retry.stdout, /postgres:/);
    assert.match(retry.stdout, /pg_isready/);
    assert.match(retry.stdout, /sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328/);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /postgres:/);
  assert.match(result.stdout, /pg_isready/);
});

test('worker appears only under its profile', () => {
  const withWorker = spawnSync('docker', ['compose', '-f', compose, '--profile', 'worker', 'config', '--services'], {
    encoding: 'utf8',
    cwd: root,
  });
  assert.equal(withWorker.status, 0, withWorker.stderr);
  assert.ok(withWorker.stdout.split(/\s+/).includes('worker'));
});

test('postgres-test profile is test-only with durability off', () => {
  const result = spawnSync('docker', ['compose', '-f', compose, '--profile', 'postgres-test', 'config'], {
    encoding: 'utf8',
    cwd: root,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /postgres-test/);
  assert.match(result.stdout, /fsync=off/);
  assert.match(result.stdout, /max_connections=300/);
  assert.match(result.stdout, /tmpfs/);
  const production = spawnSync('docker', ['compose', '-f', compose, '--profile', 'postgres', 'config'], {
    encoding: 'utf8',
    cwd: root,
    env: { ...process.env, COMPOSE_SECRETS_DIR: path.join(root, '.secrets') },
  });
  if (production.status === 0) {
    assert.doesNotMatch(production.stdout, /fsync=off/);
  }
});

test('compose file has no password literal or default secret', () => {
  const text = fs.readFileSync(compose, 'utf8');
  assert.doesNotMatch(text, /PASSWORD=[^\s$#\n]+/);
  assert.doesNotMatch(text, /^\s*password:\s*['"][^'"]+['"]/im);
  assert.match(text, /POSTGRES_PASSWORD_FILE/);
  assert.match(text, /secrets:/);
  assert.doesNotMatch(text, /postgres:\/\/[^\s]+/);
});

test('secrets directory is gitignored', () => {
  assert.match(gitignore, /^\.secrets\/?$/m);
});

test('compose-secrets creates files once and never overwrites', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-secrets-'));
  const first = ensureComposeSecrets({ dir });
  assert.deepEqual(first.created.sort(), ['pg_owner_password', 'pg_runtime_password', 'pg_super_password']);
  const owner = fs.readFileSync(path.join(dir, 'pg_owner_password'), 'utf8');
  assert.equal(owner.trim().length, 64);
  assert.equal(fs.statSync(path.join(dir, 'pg_owner_password')).mode & 0o777, 0o600);
  const second = ensureComposeSecrets({ dir });
  assert.deepEqual(second.created, []);
  assert.equal(fs.readFileSync(path.join(dir, 'pg_owner_password'), 'utf8'), owner);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('postgres init script is executable and creates owner and runtime roles', () => {
  const script = path.join(root, 'docker/postgres-init/10-roles.sh');
  assert.ok(fs.existsSync(script));
  const mode = fs.statSync(script).mode;
  assert.ok(mode & 0o111, 'init script must be executable');
  const text = fs.readFileSync(script, 'utf8');
  assert.match(text, /CREATE ROLE app_owner/);
  assert.match(text, /CREATE ROLE app_runtime/);
  assert.doesNotMatch(text, /GRANT ALL ON ALL TABLES/);
});
