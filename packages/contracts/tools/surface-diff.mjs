// Fails when a stable entry of public-surface.json was removed, renamed or changed since the last release.
// Usage: node tools/surface-diff.mjs --old <file> --new <file> [--changelog <file>]
//        node tools/surface-diff.mjs --root <folder> --base <git ref or auto> (uses CHANGELOG.md in the folder)
// Exit codes: 0 passed or not run (no release to compare with), 1 breaking change not allowed, 2 usage error.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkVersionRule, diffSurfaces, readSurface } from './lib/surface.mjs';

export function evaluate({ oldSurface, newSurface, changelog }) {
  const diff = diffSurfaces(oldSurface, newSurface);
  const rule = checkVersionRule({
    breaking: diff.breaking,
    oldVersion: oldSurface.version,
    newVersion: newSurface.version,
    changelog,
  });
  return { ...diff, rule };
}

const git = (root, args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

function flag(argv, name) {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

export function main(argv) {
  let oldSurface;
  let newSurface;
  let changelog = '';
  if (flag(argv, '--old')) {
    oldSurface = readSurface(flag(argv, '--old'));
    newSurface = readSurface(flag(argv, '--new'));
    if (flag(argv, '--changelog')) changelog = fs.readFileSync(flag(argv, '--changelog'), 'utf8');
  } else if (flag(argv, '--base')) {
    const root = path.resolve(flag(argv, '--root') ?? '.');
    let ref = flag(argv, '--base');
    try {
      if (ref === 'auto') ref = git(root, ['describe', '--tags', '--abbrev=0']).trim();
      git(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
    } catch {
      console.log('not run: there is no release to compare with');
      return 0;
    }
    const surfaceFile = path.join(root, 'public-surface.json');
    const toplevel = git(root, ['rev-parse', '--show-toplevel']).trim();
    const rel = path.relative(toplevel, surfaceFile).split(path.sep).join('/');
    oldSurface = JSON.parse(git(root, ['show', `${ref}:${rel}`]));
    newSurface = readSurface(surfaceFile);
    const logFile = path.join(root, 'CHANGELOG.md');
    if (fs.existsSync(logFile)) changelog = fs.readFileSync(logFile, 'utf8');
  } else {
    console.error('usage: surface-diff --old <file> --new <file> | --base <ref|auto> [--root <folder>]');
    return 2;
  }
  const result = evaluate({ oldSurface, newSurface, changelog });
  for (const item of result.breaking) console.log(`breaking: ${item.id} (${item.reason})`);
  for (const item of result.experimental) console.log(`experimental changed: ${item.id} (${item.reason})`);
  for (const id of result.added) console.log(`added: ${id}`);
  console.log(result.rule.message);
  return result.rule.ok ? 0 : 1;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
