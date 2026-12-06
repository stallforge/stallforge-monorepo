import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deployDocs } from './docs-deploy.mjs';

/**
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
function git(args, opts = {}) {
  const result = spawnSync('git', args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

/**
 * @returns {{ root: string, remote: string, key: string, env: NodeJS.ProcessEnv, cleanup: () => void }}
 */
function tempSignedRepo() {
  const root = mkdtempSync(join(tmpdir(), 'docs-deploy-repo-'));
  const remote = mkdtempSync(join(tmpdir(), 'docs-deploy-remote-'));
  const keyDir = mkdtempSync(join(tmpdir(), 'docs-deploy-key-'));
  const key = join(keyDir, 'id_ed25519');
  const allowed = join(keyDir, 'allowed_signers');
  spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', key], { encoding: 'utf8' });
  const pub = readFileSync(`${key}.pub`, 'utf8').trim();
  writeFileSync(allowed, `test-signer ${pub}\n`);

  git(['init', '--bare', '-b', 'active-dev'], { cwd: remote });

  git(['init', '-b', 'active-dev'], { cwd: root });
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  git(['config', 'user.name', 'Test'], { cwd: root, env });
  git(['config', 'user.email', 'test@example.com'], { cwd: root, env });
  git(['config', 'gpg.format', 'ssh'], { cwd: root, env });
  git(['config', 'user.signingkey', key], { cwd: root, env });
  git(['config', 'commit.gpgsign', 'true'], { cwd: root, env });
  git(['config', 'gpg.ssh.allowedSignersFile', allowed], { cwd: root, env });
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'index.md'), '---\ntitle: Home\n---\n\n# Home\n');
  writeFileSync(join(root, 'package.json'), '{"name":"tmp","private":true}\n');
  git(['add', '.'], { cwd: root, env });
  git(['commit', '-s', '-m', 'chore: seed'], { cwd: root, env });
  git(['remote', 'add', 'origin', remote], { cwd: root, env });
  git(['push', '-u', 'origin', 'active-dev'], { cwd: root, env });

  return {
    root,
    remote,
    key,
    env,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(remote, { recursive: true, force: true });
      rmSync(keyDir, { recursive: true, force: true });
    },
  };
}

/**
 * @param {string} outDir
 */
function fakeBuild(outDir) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'index.html'), '<html>ok</html>\n');
}

test('orphan creation and a second deploy adds a normal commit', async () => {
  const repo = tempSignedRepo();
  /** @type {string[]} */
  const commands = [];
  try {
    const first = await deployDocs({
      repoRoot: repo.root,
      build: fakeBuild,
      recordCommand: (line) => commands.push(line),
      env: repo.env,
    });
    assert.equal(first.createdOrphan, true);
    const count1 = git(['rev-list', '--count', 'gh-pages'], { cwd: repo.root, env: repo.env });
    assert.equal(count1, '1');

    const second = await deployDocs({
      repoRoot: repo.root,
      build: fakeBuild,
      recordCommand: (line) => commands.push(line),
      env: repo.env,
    });
    assert.equal(second.createdOrphan, false);
    const count2 = git(['rev-list', '--count', 'gh-pages'], { cwd: repo.root, env: repo.env });
    assert.equal(count2, '2');
    assert.ok(!commands.some((line) => /\s--force\b|\s-f\b/.test(line)));
  } finally {
    repo.cleanup();
  }
});

test('refuses when the build output contains a CNAME file', async () => {
  const repo = tempSignedRepo();
  try {
    await assert.rejects(
      () =>
        deployDocs({
          repoRoot: repo.root,
          build: (outDir) => {
            fakeBuild(outDir);
            writeFileSync(join(outDir, 'CNAME'), 'example.com\n');
          },
          env: repo.env,
        }),
      /CNAME/,
    );
  } finally {
    repo.cleanup();
  }
});

test('refuses when the docs tree has uncommitted changes', async () => {
  const repo = tempSignedRepo();
  try {
    writeFileSync(join(repo.root, 'docs', 'dirty.md'), '# dirty\n');
    await assert.rejects(
      () =>
        deployDocs({
          repoRoot: repo.root,
          build: fakeBuild,
          env: repo.env,
        }),
      /uncommitted|dirty/i,
    );
  } finally {
    repo.cleanup();
  }
});

test('refuses when commit signing is not configured', async () => {
  const repo = tempSignedRepo();
  try {
    git(['config', 'commit.gpgsign', 'false'], { cwd: repo.root, env: repo.env });
    await assert.rejects(
      () =>
        deployDocs({
          repoRoot: repo.root,
          build: fakeBuild,
          env: repo.env,
        }),
      /signing|gpgsign/i,
    );
  } finally {
    repo.cleanup();
  }
});

test('recorded commands never include a force flag', async () => {
  const repo = tempSignedRepo();
  /** @type {string[]} */
  const commands = [];
  try {
    await deployDocs({
      repoRoot: repo.root,
      build: fakeBuild,
      recordCommand: (line) => commands.push(line),
      env: repo.env,
    });
    assert.ok(commands.length > 0);
    assert.ok(!commands.some((line) => /--force|--no-verify|--no-gpg-sign|commit\.gpgsign=false/.test(line)));
    assert.ok(existsSync(join(repo.root))); // sanity
  } finally {
    repo.cleanup();
  }
});
