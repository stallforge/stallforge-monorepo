import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * @param {string[]} args
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv, recordCommand?: (line: string) => void }} opts
 */
function runGit(args, opts) {
  const line = `git ${args.join(' ')}`;
  opts.recordCommand?.(line);
  if (/\s--force\b|(^|\s)-f(\s|$)|--no-verify|--no-gpg-sign|commit\.gpgsign=false/.test(` ${args.join(' ')} `)) {
    throw new Error(`refusing forbidden git flags in: ${line}`);
  }
  const result = spawnSync('git', args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return (result.stdout || '').trim();
}

/**
 * @param {string} repoRoot
 * @param {NodeJS.ProcessEnv} [env]
 */
function readGitConfig(repoRoot, env) {
  const get = (key) => {
    const result = spawnSync('git', ['config', '--get', key], {
      cwd: repoRoot,
      env: env ?? process.env,
      encoding: 'utf8',
    });
    return result.status === 0 ? result.stdout.trim() : '';
  };
  return {
    gpgsign: get('commit.gpgsign'),
    format: get('gpg.format'),
  };
}

/**
 * @param {string} dir
 */
function clearWorktreeFiles(dir) {
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue;
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

/**
 * @param {object} options
 * @param {string} options.repoRoot
 * @param {(outDir: string) => void | Promise<void>} options.build
 * @param {(line: string) => void} [options.recordCommand]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {boolean} [options.push]
 * @returns {Promise<{ createdOrphan: boolean, commit: string }>}
 */
export async function deployDocs(options) {
  const { repoRoot, build, recordCommand, env, push = false } = options;
  const gitOpts = { cwd: repoRoot, env, recordCommand };

  const status = runGit(['status', '--porcelain', '--', 'docs'], gitOpts);
  if (status.length > 0) {
    throw new Error('docs tree has uncommitted changes; commit or stash before deploy (dirty tree)');
  }

  const { gpgsign, format } = readGitConfig(repoRoot, env);
  if (gpgsign !== 'true') {
    throw new Error('commit.gpgsign must be true; signing is not configured');
  }
  if (!format) {
    throw new Error('gpg.format is not configured; signing is not configured');
  }

  const sourceCommit = runGit(['rev-parse', 'HEAD'], gitOpts);
  const outDir = mkdtempSync(join(tmpdir(), 'docs-deploy-out-'));
  const worktreeDir = mkdtempSync(join(tmpdir(), 'docs-deploy-wt-'));
  // mkdtemp creates the directory; git worktree add needs the path absent
  rmSync(worktreeDir, { recursive: true, force: true });
  let createdOrphan = false;

  try {
    await build(outDir);
    if (existsSync(join(outDir, 'CNAME'))) {
      throw new Error('build output contains a CNAME file; custom domains are not allowed');
    }
    writeFileSync(join(outDir, '.nojekyll'), '');

    const local = runGit(['branch', '--list', 'gh-pages'], gitOpts);
    const remote = runGit(['branch', '-r', '--list', '*/gh-pages'], gitOpts);

    if (!local && !remote) {
      runGit(['worktree', 'add', '--orphan', '-b', 'gh-pages', worktreeDir], gitOpts);
      createdOrphan = true;
    } else {
      if (!local && remote) {
        const remoteRef = remote.split('\n')[0].trim();
        runGit(['branch', 'gh-pages', remoteRef], gitOpts);
      }
      runGit(['worktree', 'add', worktreeDir, 'gh-pages'], gitOpts);
    }

    clearWorktreeFiles(worktreeDir);
    cpSync(outDir, worktreeDir, { recursive: true });
    // Stamp ensures a second deploy with identical HTML still creates a new commit.
    writeFileSync(join(worktreeDir, '.deploy-stamp'), `${sourceCommit}\n${Date.now()}\n`);

    const wt = { cwd: worktreeDir, env, recordCommand };
    runGit(['add', '-A'], wt);
    runGit(['commit', '-s', '-m', 'docs: publish the documentation site', '-m', `Source commit: ${sourceCommit}`], wt);
    const commit = runGit(['rev-parse', 'HEAD'], wt);
    runGit(['worktree', 'remove', worktreeDir], gitOpts);

    if (push) {
      runGit(['push', 'origin', 'gh-pages'], gitOpts);
    } else {
      console.log('Deploy commit created on gh-pages.');
      console.log('Push when ready: git push origin gh-pages');
    }

    return { createdOrphan, commit };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    if (existsSync(worktreeDir)) {
      try {
        runGit(['worktree', 'remove', worktreeDir], gitOpts);
      } catch {
        rmSync(worktreeDir, { recursive: true, force: true });
        try {
          runGit(['worktree', 'prune'], gitOpts);
        } catch {
          // best-effort cleanup
        }
      }
    }
  }
}
