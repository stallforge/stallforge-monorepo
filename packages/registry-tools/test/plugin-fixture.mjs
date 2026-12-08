// Builds a tiny git repository with a valid plugin that the gate can prepare.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { brand } from '#contracts/brand';
import { sandbox, scaffold } from '../../cli/test/helpers.mjs';
import { defaultRunners } from '../src/runners.mjs';
import { tempDir } from './helpers.mjs';

function git(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

export function mapRepositoryRunner(repository, localPath, base = defaultRunners) {
  return {
    ...base,
    git: (args, options) => {
      const mapped = args.map((arg) => (arg === repository ? localPath : arg));
      return base.git(mapped, options);
    },
    npm: base.npm,
  };
}

export function writeLicense(dir, text = 'MIT License\n') {
  fs.writeFileSync(path.join(dir, 'LICENSE'), text);
}

export function writeLockfile(dir) {
  const lock = {
    name: path.basename(dir),
    version: '0.1.0',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': {
        name: path.basename(dir),
        version: '0.1.0',
        license: 'MIT',
      },
    },
  };
  fs.writeFileSync(path.join(dir, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
}

/**
 * @param {{ name?: string, license?: string, tag?: string, mutate?: (project: string) => void }} [options]
 */
export async function createPluginRepo(options = {}) {
  const name = options.name ?? 'gate-demo';
  const license = options.license ?? 'MIT';
  const tag = options.tag ?? 'v0.1.0';
  const box = sandbox();
  const project = await scaffold(box, name, ['--license', license]);
  writeLicense(project);
  writeLockfile(project);
  if (options.mutate) options.mutate(project);

  // Move the project into its own temp git root so dispose can clean the sandbox separately.
  const repoDir = tempDir('registry-plugin-repo-');
  fs.cpSync(project, repoDir, { recursive: true });
  box.dispose();

  git(['init'], repoDir);
  git(['config', 'user.email', 'gate-fixture@example.test'], repoDir);
  git(['config', 'user.name', 'Gate Fixture'], repoDir);
  git(['add', '.'], repoDir);
  git(['commit', '-m', 'fixture'], repoDir);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
  git(['tag', tag], repoDir);

  const repository = `https://github.com/acme/${name}`;
  return {
    repoDir,
    commit,
    tag,
    name,
    repository,
    runners: mapRepositoryRunner(repository, repoDir),
    dispose: () => fs.rmSync(repoDir, { recursive: true, force: true }),
  };
}

export function pointerFor(fixture, versions) {
  return {
    format: 1,
    name: fixture.name,
    repository: fixture.repository,
    versions: versions ?? [
      {
        version: '0.1.0',
        tag: fixture.tag,
        commit: fixture.commit,
      },
    ],
  };
}

export function wrapEntryForIndex(entry, extras = {}) {
  const HEX40 = entry.source?.commit ?? 'b'.repeat(40);
  return {
    ...entry,
    reviewed: false,
    review: { at: String(entry.published_at ?? '1970-01-01').slice(0, 10), commit: HEX40 },
    author: {
      key_id: 'acme-2027',
      public_key: Buffer.alloc(32, 7).toString('base64'),
      signature: Buffer.alloc(64, 8).toString('base64'),
    },
    ...extras,
  };
}

export function onePluginIndex(entry, extras = {}) {
  const plugin = wrapEntryForIndex(entry, extras);
  return {
    format: 1,
    version: 1,
    issued_at: '2027-01-04T00:00:00.000Z',
    expires_at: '2027-01-18T00:00:00.000Z',
    signing_key_id: 'ci-2027-01',
    plugins: [plugin],
    revoked: [],
  };
}

export { brand };
