// Builds a Docker build context. In a monorepo checkout it copies the root lock file and workspace packages.
// In a sibling checkout with file: links it keeps that layout so npm ci can use each package lock.
// Usage: node tools/image-context.mjs --out <folder> [--build <tag>]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP = new Set([
  'node_modules',
  '.git',
  '.github',
  '.husky',
  '.cursor',
  '.local',
  '.image-context',
  '.env',
  'test',
]);
const RUNTIME_ITEMS = ['package.json', 'package-lock.json', 'src', 'migrations', 'plugins'];
const copyTree = (from, to) =>
  fs.cpSync(from, to, { recursive: true, filter: (source) => !SKIP.has(path.basename(source)) });

function monorepoRootOf(runtimeRoot) {
  const candidate = path.resolve(runtimeRoot, '../..');
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(candidate, 'package.json'), 'utf8'));
    if (Array.isArray(pkg.workspaces)) return candidate;
  } catch {
    /* not a monorepo root */
  }
  return null;
}

export function linkedSiblings(root) {
  const found = new Map();
  const queue = [root];
  while (queue.length > 0) {
    const dir = queue.shift();
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    for (const spec of Object.values(pkg.dependencies ?? {})) {
      if (typeof spec !== 'string' || !spec.startsWith('file:../')) continue;
      const target = path.resolve(dir, spec.slice('file:'.length));
      if (!found.has(target)) {
        found.set(target, true);
        queue.push(target);
      }
    }
  }
  if (found.size > 0) return [...found.keys()];

  const monorepoRoot = monorepoRootOf(root);
  if (!monorepoRoot) return [];
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const selfName = typeof pkg.name === 'string' ? pkg.name : '';
  const slash = selfName.lastIndexOf('/');
  const scopePrefix = slash > 0 ? `${selfName.slice(0, slash)}/` : '';
  const out = [];
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    if (!scopePrefix || !name.startsWith(scopePrefix)) continue;
    const short = name.slice(scopePrefix.length);
    for (const base of ['packages', 'plugins', 'templates']) {
      const dir = path.join(monorepoRoot, base, short);
      if (fs.existsSync(path.join(dir, 'package.json'))) {
        out.push(dir);
        break;
      }
    }
  }
  return out;
}

function listWorkspaceDirs(monorepoRoot) {
  const pkg = JSON.parse(fs.readFileSync(path.join(monorepoRoot, 'package.json'), 'utf8'));
  /** @type {string[]} */
  const dirs = [];
  for (const pattern of pkg.workspaces ?? []) {
    if (pattern.endsWith('/*')) {
      const base = pattern.slice(0, -2);
      const folder = path.join(monorepoRoot, base);
      if (!fs.existsSync(folder)) continue;
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(folder, entry.name);
        if (fs.existsSync(path.join(dir, 'package.json'))) dirs.push(dir);
      }
      continue;
    }
    const dir = path.join(monorepoRoot, pattern);
    if (fs.existsSync(path.join(dir, 'package.json'))) dirs.push(dir);
  }
  return dirs;
}

function buildSiblingContext({ root, out }) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'runtime'), { recursive: true });
  for (const item of RUNTIME_ITEMS) {
    const from = path.join(root, item);
    if (fs.existsSync(from)) copyTree(from, path.join(out, 'runtime', item));
  }
  const siblings = linkedSiblings(root);
  for (const dir of siblings) copyTree(dir, path.join(out, path.basename(dir)));
  fs.copyFileSync(path.join(root, 'Dockerfile'), path.join(out, 'Dockerfile'));
  fs.writeFileSync(path.join(out, '.dockerignore'), '**/node_modules\n**/.git\n**/test\n');
  return { siblings: siblings.map((dir) => path.basename(dir)), mode: 'siblings' };
}

function buildMonorepoContext({ root, out }) {
  const monorepoRoot = monorepoRootOf(root);
  if (!monorepoRoot) throw new Error('monorepo root not found');
  const resolvedOut = path.resolve(out);
  // The context folder must sit outside every workspace package so copy cannot nest into itself.
  for (const dir of listWorkspaceDirs(monorepoRoot)) {
    const resolvedDir = path.resolve(dir);
    if (resolvedOut === resolvedDir || resolvedOut.startsWith(`${resolvedDir}${path.sep}`)) {
      throw new Error(`image context out folder must not sit under a workspace package (${resolvedOut})`);
    }
  }
  fs.rmSync(resolvedOut, { recursive: true, force: true });
  fs.mkdirSync(resolvedOut, { recursive: true });
  fs.copyFileSync(path.join(monorepoRoot, 'package.json'), path.join(resolvedOut, 'package.json'));
  fs.copyFileSync(path.join(monorepoRoot, 'package-lock.json'), path.join(resolvedOut, 'package-lock.json'));
  if (fs.existsSync(path.join(monorepoRoot, '.npmrc'))) {
    fs.copyFileSync(path.join(monorepoRoot, '.npmrc'), path.join(resolvedOut, '.npmrc'));
  }
  const siblings = [];
  for (const dir of listWorkspaceDirs(monorepoRoot)) {
    const rel = path.relative(monorepoRoot, dir);
    copyTree(dir, path.join(resolvedOut, rel));
    siblings.push(path.basename(dir));
  }
  // Prefer the runtime Dockerfile from the package so the pin lives next to the image entry.
  fs.copyFileSync(path.join(root, 'Dockerfile'), path.join(resolvedOut, 'Dockerfile'));
  fs.writeFileSync(path.join(resolvedOut, '.dockerignore'), '**/node_modules\n**/.git\n**/test\n**/.env\n');
  return { siblings, mode: 'monorepo' };
}

export function buildContext({ root, out }) {
  if (monorepoRootOf(root)) return buildMonorepoContext({ root, out });
  return buildSiblingContext({ root, out });
}

const flag = (argv, name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const monorepoRoot = monorepoRootOf(root);
  const defaultOut = monorepoRoot ? path.join(monorepoRoot, '.image-context') : path.join(root, '.image-context');
  const out = path.resolve(flag(process.argv, '--out') ?? defaultOut);
  const { siblings, mode } = buildContext({ root, out });
  console.log(
    `context written to ${out} (${mode}) with ${siblings.length ? siblings.join(', ') : 'no linked packages'}`,
  );
  const tag = flag(process.argv, '--build');
  if (tag !== undefined) process.exit(spawnSync('docker', ['build', '-t', tag, out], { stdio: 'inherit' }).status ?? 1);
}
